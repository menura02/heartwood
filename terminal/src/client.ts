import { HeartwoodError } from './failures.ts';
import type { FailureCode } from './failures.ts';
import { randomUUID } from 'node:crypto';
import {
  CollectStrategy, DeviceId, DeviceLists, EncryptionSettings, HistoryVisibility, OlmMachine,
  RequestType, RoomId, StoreType, UserId,
} from '@matrix-org/matrix-sdk-crypto-nodejs';
import type { ToDeviceRequest } from '@matrix-org/matrix-sdk-crypto-nodejs';
import { MatrixFailure, MatrixHttp, MatrixTransportFailure, part } from './matrix.ts';
import type { Login } from './matrix.ts';
import {
  hasEventId, hasIgnoredUsers, hasJoinedRooms, hasRoomId, isEvent, isKeyClaim,
  isKeyQuery, isKeyUpload, isRecord, isRoomState, isSyncResponse, validated,
} from './matrix-response.ts';
import type { KeyQueryResponse } from './matrix-response.ts';
import {
  assertRoom, assertRoomMembership, assertRoomSettings, assertTargets, assertTrusted,
  deviceCode, localUser, megolm, minimumStorePassphraseLength, normalizeDeviceCode, trustedSender,
} from './policy.ts';
import type { DeviceIdentity, StateEvent } from './policy.ts';
import { Profile } from './profile.ts';
import type { ChatLine } from './chat-feed.ts';
import { readForwardPage, readHistoryPage } from './history.ts';
import type { HistoryEvent, HistoryPage } from './history.ts';
import { LiveTimeline } from './live-timeline.ts';
import { SendAttempts } from './send-attempts.ts';
import type { PendingSendStatus, SendResult } from './send-attempts.ts';
import type { Conversation } from './conversation-list.ts';
import { SessionUnread } from './unread.ts';
import { SyncOwner } from './sync-owner.ts';
import { RoomActivity } from './room-activity.ts';

interface PreparedSend {
  path: string;
  ciphertext: {algorithm: string; ciphertext: string};
  recipient: DeviceIdentity;
  token: string | undefined;
}

export type OnboardingStep = 'accept' | 'wait' | 'verify' | 'changed' | 'ready' | 'invite' | 'unavailable';

type PolicyCheck = 'pass' | 'fail' | 'unknown';
export interface ChatStatus {
  checkedAt: number;
  connection: 'connected' | 'failed';
  peer?: string;
  device?: string;
  verification: 'verified' | 'unverified' | 'changed' | 'unknown';
  encryption: PolicyCheck;
  membership: PolicyCheck;
  sending: 'allowed' | 'blocked' | 'unknown';
  pending: PendingSendStatus;
  reason?: unknown;
}

// The server sends each invite once, so an invite that is not stored is lost. A per-sender limit keeps one
// flooding account from crowding out the real peer; the total limit keeps profile.json far below 1 MiB.
export const maxInvitesPerSender = 4;
export const maxStoredInvites = 1024;

function roomHidden(error: unknown): boolean {
  return error instanceof MatrixFailure && [403, 404].includes(error.status) && error.code !== 'M_UNKNOWN_TOKEN';
}

const sendPolicyFailures =new Set<FailureCode>([
  'roomIdRequired', 'invalidRoomSettings', 'invalidRoomMembership', 'invalidPeerId', 'peerBlocked',
  'chatPeerChanged', 'noVerifiableDevice', 'tooManyDevices', 'invalidDeviceKeys', 'deviceNotVerified',
  'trustedDeviceChanged', 'sendInProgress', 'pendingSendExists', 'pendingSendLimit',
]);

export class Heartwood {
  readonly identity: DeviceIdentity;
  readonly http: MatrixHttp;
  readonly profile: Profile;
  private readonly machine: OlmMachine;
  private readonly invites: Map<string, string>;
  private readonly sends = new SendAttempts<PreparedSend>();
  private readonly syncOwner = new SyncOwner<string>();
  private closing?: Promise<void>;
  readonly unread = new SessionUnread();
  private readonly activity = new RoomActivity();
  private firstSync = true;

  private constructor(http: MatrixHttp, profile: Profile, machine: OlmMachine, session: Login) {
    this.http = http;
    this.profile = profile;
    this.machine = machine;
    this.invites = new Map(profile.data.sync?.invites);
    const keys = machine.identityKeys;
    this.identity = { user: session.user_id, device: session.device_id,
      ed: keys.ed25519.toBase64(), curve: keys.curve25519.toBase64() };
  }

  static async open(http: MatrixHttp, profile: Profile, session: Login, passphrase: string): Promise<Heartwood> {
    if (passphrase.length < minimumStorePassphraseLength) throw new HeartwoodError('storePassphraseTooShort');
    const keyPath = await profile.cryptoStorePath();
    const machine = await OlmMachine.initialize(new UserId(session.user_id), new DeviceId(session.device_id),
      keyPath, passphrase, StoreType.Sqlite).catch(() => {
      throw new HeartwoodError('cryptoStoreOpenFailed');
    });
    let client: Heartwood | undefined;
    try {
      client = new Heartwood(http, profile, machine, session);
      if (profile.data.identity) assertTrusted(profile.data.identity, client.identity);
      else await profile.save({identity: client.identity});
      await client.sync();
      return client;
    } catch (error) {
      if (client) await client.close();
      else machine.close();
      throw error;
    }
  }

  close(): Promise<void> {
    return this.closing ??= this.syncOwner.stop().then(() => this.machine.close());
  }

  private async keyRequest(request: { type: RequestType; id: string; body: string }): Promise<KeyQueryResponse | undefined> {
    const endpoint = {
      [RequestType.KeysUpload]: 'keys/upload',
      [RequestType.KeysQuery]: 'keys/query',
      [RequestType.KeysClaim]: 'keys/claim',
    }[request.type as RequestType.KeysUpload | RequestType.KeysQuery | RequestType.KeysClaim];
    if (!endpoint) throw new HeartwoodError('unexpectedKeyRequest');
    const response = await this.http.request('POST', endpoint, JSON.parse(request.body));
    let keys: KeyQueryResponse | undefined;
    if (endpoint === 'keys/query') keys = validated(response, isKeyQuery, 'invalidDeviceKeys');
    else validated(response, endpoint === 'keys/upload' ? isKeyUpload : isKeyClaim, 'matrixInvalidResponse');
    await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(response));
    return keys;
  }

  sync(): Promise<string> {
    return this.syncOwner.run(owner => this.http.withSignal(owner, () => this.syncOnce()), this.http.currentSignal);
  }

  private async syncOnce(): Promise<string> {
    const query = new URLSearchParams({ timeout: '0', set_presence: 'offline' });
    const previous = this.profile.data.sync;
    if (previous) query.set('since', previous.cursor);
    const body = await this.http.request('GET', 'sync?' + query).catch((error: unknown) => {
      // Only the first sync returns every pending invite at once, so it can outgrow the response limit.
      if (!previous && error instanceof HeartwoodError && error.code === 'matrixResponseTooLarge') {
        throw new HeartwoodError('firstSyncTooLarge');
      }
      throw error;
    });
    const response = validated(body, isSyncResponse, 'invalidSyncResponse');
    const users = (values: string[] = []) => values.map(value => new UserId(value));
    await this.machine.receiveSyncChanges(JSON.stringify(response.to_device?.events ?? []),
      new DeviceLists(users(response.device_lists?.changed), users(response.device_lists?.left)),
      response.device_one_time_keys_count ?? {}, response.device_unused_fallback_key_types ?? []);
    for (const request of await this.machine.outgoingRequests()) {
      if ([RequestType.KeysUpload, RequestType.KeysQuery, RequestType.KeysClaim].includes(request.type)) {
        await this.keyRequest(request);
      }
    }
    for (const [room, invite] of Object.entries(response.rooms?.invite ?? {})) {
      const peer = this.pendingPeer(invite.invite_state.events);
      if (!peer) this.invites.delete(room);
      else if (this.invites.has(room) || (this.invites.size < maxStoredInvites &&
          [...this.invites.values()].filter(sender => sender === peer).length < maxInvitesPerSender)) {
        this.invites.set(room, peer);
      }
    }
    for (const room of Object.keys(response.rooms?.leave ?? {})) this.invites.delete(room);
    for (const room of Object.keys(response.rooms?.join ?? {})) this.invites.delete(room);
    // A later sync acknowledges to-device events. Persist only after the SDK stores their keys.
    await this.profile.save({sync: {cursor: response.next_batch, invites: [...this.invites]}});
    this.unread.observe(response.rooms?.join ?? {}, this.identity.user, this.firstSync);
    for (const room of Object.keys(response.rooms?.leave ?? {})) this.unread.forget(room);
    this.activity.observe([...Object.keys(response.rooms?.join ?? {}), ...Object.keys(response.rooms?.leave ?? {})],
      (response.to_device?.events?.length ?? 0) > 0);
    this.firstSync = false;
    return response.next_batch;
  }

  private activePeer(peer: string): string {
    localUser(peer, this.identity.user);
    if (this.profile.data.blocked.includes(peer)) throw new HeartwoodError('peerBlocked');
    return peer;
  }

  async invite(peer: string): Promise<string> {
    this.activePeer(peer);
    const response = await this.http.request('POST', 'createRoom', {
      visibility: 'private', preset: 'private_chat', is_direct: true, invite: [peer],
      creation_content: { 'm.federate': false },
      initial_state: [
        { type: 'com.heartwood.direct', state_key: '', content: { version: 1 } },
        { type: 'm.room.encryption', state_key: '', content: { algorithm: megolm } },
        { type: 'm.room.history_visibility', state_key: '', content: { history_visibility: 'joined' } },
      ],
    });
    return validated(response, hasRoomId, 'matrixInvalidResponse').room_id;
  }

  async pending(): Promise<Array<{room: string; peer: string}>> {
    await this.sync();
    return [...this.invites].filter(([, peer]) => !this.profile.data.blocked.includes(peer))
      .map(([room, peer]) => ({room, peer}));
  }

  private pendingPeer(state: StateEvent[]): string | undefined {
    const own = state.find(event => event.type === 'm.room.member' && event.state_key === this.identity.user);
    if (!own?.sender || own.content.membership !== 'invite') return undefined;
    try {
      assertRoomSettings(state);
      return this.activePeer(own.sender);
    }
    catch { return undefined; }
  }

  async accept(room: string): Promise<void> {
    await this.sync();
    const peer = this.invites.get(room);
    if (!peer) throw new HeartwoodError('inviteNotVerified');
    this.activePeer(peer);
    const response = await this.http.request('POST', `join/${part(room)}`, {});
    try {
      if (validated(response, hasRoomId, 'matrixInvalidResponse').room_id !== room) {
        throw new HeartwoodError('matrixInvalidResponse');
      }
      if (await this.roomPeer(room) !== peer) throw new HeartwoodError('invitePeerChanged');
    } catch (error) {
      await this.leave(room);
      throw error;
    }
    this.invites.delete(room);
  }

  async reject(room: string): Promise<void> {
    await this.sync();
    if (!this.invites.has(room)) throw new HeartwoodError('noPendingInvite');
    await this.leave(room);
  }

  private async leave(room: string): Promise<void> {
    validated(await this.http.request('POST', `rooms/${part(room)}/leave`, {}), isRecord, 'matrixInvalidResponse');
    this.invites.delete(room);
  }

  async block(peer: string): Promise<void> {
    localUser(peer, this.identity.user);
    if (!this.profile.data.blocked.includes(peer)) {
      const pins = { ...this.profile.data.pins };
      delete pins[peer];
      await this.profile.save({blocked: [...this.profile.data.blocked, peer], pins});
    }
    const path = `user/${part(this.identity.user)}/account_data/m.ignored_user_list`;
    const previous = await this.http.request('GET', path)
      .then(response => validated(response, hasIgnoredUsers, 'matrixInvalidResponse'))
      .catch((error: unknown) => {
        if (error instanceof MatrixFailure && error.status === 404 && error.code === 'M_NOT_FOUND') {
          return {ignored_users: {}};
        }
        throw error;
      });
    const response = await this.http.request('PUT', path, {ignored_users: {...previous.ignored_users, [peer]: {}}});
    validated(response, isRecord, 'matrixInvalidResponse');
    for (const [room, sender] of this.invites) {
      if (sender === peer) await this.leave(room);
    }
    for (const room of await this.rooms()) {
      const state = await this.roomState(room);
      const member = state.find(event => event.type === 'm.room.member' && event.state_key === peer);
      const direct = state.some(event => event.type === 'com.heartwood.direct' && event.content.version === 1);
      if (direct && member && ['join', 'invite'].includes(String(member.content.membership))) await this.leave(room);
    }
  }

  async rooms(): Promise<string[]> {
    const response = await this.http.request('GET', 'joined_rooms');
    return validated(response, hasJoinedRooms, 'matrixInvalidResponse').joined_rooms;
  }

  private async roomState(room: string): Promise<StateEvent[]> {
    if (!room.startsWith('!')) throw new HeartwoodError('roomIdRequired');
    const response = await this.http.request('GET', `rooms/${part(room)}/state`);
    return validated(response, isRoomState, 'matrixInvalidResponse');
  }

  private async roomPeer(room: string, expectedPeer?: string): Promise<string> {
    const peer = this.activePeer(assertRoom(await this.roomState(room), this.identity.user));
    if (expectedPeer !== undefined && peer !== expectedPeer) throw new HeartwoodError('chatPeerChanged');
    return peer;
  }

  async detailedStatus(room: string, expectedPeer?: string): Promise<ChatStatus> {
    const report: ChatStatus = {
      checkedAt: Date.now(), connection: 'failed', verification: 'unknown', encryption: 'unknown',
      membership: 'unknown', sending: 'unknown', pending: this.sends.status(room),
    };
    try {
      await this.sendDevices(room, expectedPeer, report);
      this.sends.assertCanStart(room);
      report.sending = 'allowed';
    } catch (error) {
      report.reason = error;
      if (error instanceof MatrixTransportFailure ||
          (error instanceof MatrixFailure && error.status >= 500) ||
          (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))) {
        report.connection = 'failed';
      }
      if ((error instanceof HeartwoodError && sendPolicyFailures.has(error.code)) ||
          (error instanceof MatrixFailure && [401, 403, 404].includes(error.status))) {
        report.sending = 'blocked';
      }
    }
    report.checkedAt = Date.now();
    report.pending = this.sends.status(room);
    return report;
  }

  private async verifiedPeer(peer: string): Promise<boolean> {
    return await this.peerTrust(peer) === 'verified';
  }

  private async peerTrust(peer: string): Promise<'unverified' | 'changed' | 'verified'> {
    const [own, recipient] = await this.devices([this.identity.user, peer]);
    assertTrusted(this.identity, own);
    const pin = this.profile.data.pins[peer];
    if (!pin) return 'unverified';
    return deviceCode(pin) === deviceCode(recipient) ? 'verified' : 'changed';
  }

  async onboardingStep(): Promise<OnboardingStep> {
    if ((await this.pending()).length) return 'accept';
    let waiting = false;
    let unavailable = false;
    for (const room of await this.rooms()) {
      const state = await this.roomState(room).catch(error => {
        if (roomHidden(error)) return undefined;
        throw error;
      });
      if (!state) { unavailable = true; continue; }
      let peer: string;
      try {
        peer = this.activePeer(assertRoom(state, this.identity.user));
      } catch (error) {
        if (!(error instanceof HeartwoodError)) throw error;
        if (error.code === 'invalidRoomSettings' || error.code === 'peerBlocked') continue;
        if (error.code === 'invalidRoomMembership') {
          const active = state.filter(event => event.type === 'm.room.member' &&
            ['join', 'invite', 'knock'].includes(String(event.content.membership)));
          const invite = active.find(event => event.state_key !== this.identity.user);
          if (active.length === 2 && invite?.sender === this.identity.user &&
              invite.content.membership === 'invite' &&
              active.some(event => event.state_key === this.identity.user && event.content.membership === 'join') &&
              !this.profile.data.blocked.includes(invite.state_key)) {
            waiting = true;
            continue;
          }
        }
        unavailable = true;
        continue;
      }
      const trust = await this.peerTrust(peer);
      return trust === 'verified' ? 'ready' : trust === 'changed' ? 'changed' : 'verify';
    }
    return waiting ? 'wait' : unavailable ? 'unavailable' : 'invite';
  }

  async conversations(): Promise<{rooms: Conversation[]; unavailable: number}> {
    const rooms: Conversation[] = [];
    let unavailable = 0;
    for (const room of await this.rooms()) {
      try {
        const peer = await this.roomPeer(room);
        const verified = await this.verifiedPeer(peer).catch(() => undefined);
        rooms.push({room, peer, verified});
      } catch (error) {
        // Same rule as onboardingStep: a room that fails the policy or hides its state is unavailable.
        // Network and session errors stop the list instead of being counted as rooms.
        if (error instanceof MatrixTransportFailure ||
            (!(error instanceof HeartwoodError) && !roomHidden(error))) throw error;
        unavailable++;
      }
    }
    return {rooms, unavailable};
  }

  private async devices(users: string[]): Promise<DeviceIdentity[]> {
    const response = await this.keyRequest(this.machine.queryKeysForUsers(users.map(user => new UserId(user))));
    const devices: DeviceIdentity[] = [];
    for (const user of users) {
      const entries = Object.entries(response?.device_keys?.[user] ?? {});
      if (entries.length === 0) throw new HeartwoodError('noVerifiableDevice');
      if (entries.length > 1) throw new HeartwoodError('tooManyDevices');
      const [device, key] = entries[0];
      const ed = key.keys[`ed25519:${device}`];
      const curve = key.keys[`curve25519:${device}`];
      devices.push({ user, device, ed, curve });
    }
    return devices;
  }

  async verify(peer: string, code: string): Promise<void> {
    const normalized = normalizeDeviceCode(code);
    this.activePeer(peer);
    const [actual] = await this.devices([peer]);
    const prior = this.profile.data.pins[peer];
    if (prior) assertTrusted(prior, actual);
    if (deviceCode(actual) !== normalized) throw new HeartwoodError('deviceCodeMismatch');
    await this.profile.save({pins: { ...this.profile.data.pins, [peer]: actual }});
  }

  private async share(request: ToDeviceRequest, devices: DeviceIdentity[]): Promise<void> {
    const body = JSON.parse(request.body) as unknown;
    if (request.eventType !== 'm.room.encrypted') throw new HeartwoodError('unencryptedKeyEvent');
    assertTargets(body, devices);
    const response = validated(await this.http.request('PUT',
      `sendToDevice/${part(request.eventType)}/${part(request.txnId)}`, body), isRecord, 'matrixInvalidResponse');
    await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(response));
  }

  async send(room: string, message: string, expectedPeer?: string): Promise<SendResult> {
    if (!message.trim() || Buffer.byteLength(message, 'utf8') > 4000) throw new HeartwoodError('invalidMessageSize');
    return this.sends.start(room, () => this.prepareSend(room, message, expectedPeer), prepared => this.submitSend(prepared));
  }

  pendingSendRooms(): string[] {
    return this.sends.pendingRooms();
  }

  prepareSendDiscard(room: string): () => void {
    return this.sends.prepareDiscard(room);
  }

  async retrySend(room: string, expectedPeer?: string): Promise<SendResult> {
    return this.sends.retry(room, async prepared => {
      const [, recipient] = await this.sendDevices(room, expectedPeer);
      assertTrusted(prepared.recipient, recipient);
      if (this.http.token !== prepared.token) throw new HeartwoodError('sendSessionChanged');
    }, prepared => this.submitSend(prepared));
  }

  private async sendDevices(room: string, expectedPeer?: string, report?: ChatStatus): Promise<[DeviceIdentity, DeviceIdentity]> {
    await this.sync();
    if (report) report.connection = 'connected';
    const state = await this.roomState(room);
    let settingsError: unknown;
    try {
      assertRoomSettings(state);
      if (report) report.encryption = 'pass';
    } catch (error) {
      if (!report) throw error;
      if (error instanceof HeartwoodError && error.code === 'invalidRoomSettings') report.encryption = 'fail';
      settingsError = error;
    }
    let peer: string;
    try {
      peer = assertRoomMembership(state, this.identity.user);
      if (report) {
        report.membership = 'pass';
        report.peer = peer;
      }
    } catch (error) {
      if (report && error instanceof HeartwoodError && ['invalidRoomMembership', 'invalidPeerId'].includes(error.code)) {
        report.membership = 'fail';
      }
      throw settingsError ?? error;
    }
    if (settingsError) throw settingsError;
    this.activePeer(peer);
    if (expectedPeer !== undefined && peer !== expectedPeer) throw new HeartwoodError('chatPeerChanged');
    const [own, recipient] = await this.devices([this.identity.user, peer]);
    if (report) report.device = recipient.device;
    assertTrusted(this.identity, own);
    try {
      assertTrusted(this.profile.data.pins[peer], recipient);
      if (report) report.verification = 'verified';
    } catch (error) {
      if (report && error instanceof HeartwoodError) {
        if (error.code === 'deviceNotVerified') report.verification = 'unverified';
        if (error.code === 'trustedDeviceChanged') report.verification = 'changed';
      }
      throw error;
    }
    return [own, recipient];
  }

  private async prepareSend(room: string, message: string, expectedPeer?: string): Promise<PreparedSend> {
    const [own, recipient] = await this.sendDevices(room, expectedPeer);
    const users = [own.user, recipient.user].map(user => new UserId(user));
    const claim = await this.machine.getMissingSessions(users);
    if (claim) await this.keyRequest(claim);
    const roomId = new RoomId(room);
    const settings = new EncryptionSettings();
    settings.historyVisibility = HistoryVisibility.Joined;
    // The binding has no local-trust setter. Check every resulting Olm ciphertext before sending.
    settings.sharingStrategy = CollectStrategy.AllDevices;
    for (const request of await this.machine.shareRoomKey(roomId, users, settings)) {
      await this.share(request, [own, recipient]);
    }
    const ciphertext = JSON.parse(await this.machine.encryptRoomEvent(roomId, 'm.room.message',
      JSON.stringify({ msgtype: 'm.text', body: message }))) as {algorithm?: string; ciphertext?: string};
    if (ciphertext.algorithm !== megolm || !ciphertext.ciphertext) throw new HeartwoodError('encryptionFailed');
    return {path: `rooms/${part(room)}/send/m.room.encrypted/${randomUUID()}`,
      ciphertext: {...ciphertext, algorithm: megolm, ciphertext: ciphertext.ciphertext},
      recipient, token: this.http.token};
  }

  private async submitSend(prepared: PreparedSend): Promise<string> {
    const response = await this.http.request('PUT', prepared.path, prepared.ciphertext);
    return validated(response, hasEventId, 'matrixInvalidResponse').event_id;
  }

  async historyPage(room: string, before?: string, expectedPeer?: string): Promise<HistoryPage> {
    await this.sync();
    const peer = await this.roomPeer(room, expectedPeer);
    const {events, next} = await readHistoryPage(path => this.http.request('GET', path), room, before);
    await this.roomPeer(room, peer);
    const history: ChatLine[] = [];
    for (const event of events) {
      const line = await this.decode(room, peer, event);
      if (line) history.push(line);
    }
    await this.roomPeer(room, peer);
    return {lines: history, next};
  }

  async openLive(room: string, expectedPeer?: string) {
    const anchor = await this.sync();
    const peer = await this.roomPeer(room, expectedPeer);
    const request = (path: string) => this.http.request('GET', path);
    const timeline = new LiveTimeline(anchor);
    const {events} = await readHistoryPage(request, room, anchor);
    await this.roomPeer(room, peer);
    const decode = (event: HistoryEvent) => this.decode(room, peer, event);
    const initial = await timeline.show(events, decode);
    await this.roomPeer(room, peer);
    let catchingUp = false;
    // The activity mark taken before the sync that bounded the last successful read. The first refresh
    // always reads, because activity before it was not recorded for this reader.
    let readMark: string | undefined;
    const refresh = async (): Promise<ChatLine[]> => {
      const before = this.activity.mark(room);
      const until = await this.sync();
      // Sync reports every timeline, membership and leave change for the room, and every to-device
      // event that may carry a missing key. Without any of them since the last read there is nothing
      // new to read or decrypt. A concurrent sync can only change the mark, which forces a read.
      if (!catchingUp && this.activity.mark(room) === readMark) return [];
      const lines = await timeline.poll(async from => {
        await this.roomPeer(room, peer);
        const page = await readForwardPage(request, room, from, until);
        await this.roomPeer(room, peer);
        catchingUp = page.next !== undefined && page.next !== until;
        return page;
      }, decode);
      readMark = before;
      return lines;
    };
    return {
      initial,
      peer,
      get catchingUp() { return catchingUp; },
      send: (message: string) => this.send(room, message, peer),
      retry: () => this.retrySend(room, peer),
      refresh,
    };
  }

  private async decode(room: string, peer: string, event: HistoryEvent): Promise<ChatLine | undefined> {
    if (event.type !== 'm.room.encrypted' || typeof event.event_id !== 'string' ||
        (event.sender !== peer && event.sender !== this.identity.user)) return;
    const timestamp = event.origin_server_ts;
    const line: ChatLine = {id: event.event_id, sender: event.sender};
    if (typeof timestamp === 'number' && Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15) {
      line.timestamp = timestamp;
    }
    const expected = event.sender === peer ? this.profile.data.pins[peer] : this.identity;
    try {
      const clear = await this.machine.decryptRoomEvent(JSON.stringify(event), new RoomId(room));
      const value: unknown = JSON.parse(clear.event);
      if (!trustedSender(clear, expected) || !isEvent(value) || value.type !== 'm.room.message' ||
          value.content.msgtype !== 'm.text' || typeof value.content.body !== 'string') return line;
      return {...line, body: value.content.body};
    } catch {
      return line;
    }
  }
}
