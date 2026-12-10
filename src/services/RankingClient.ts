import { RANKING_CONFIG, RANKING_MANIFEST } from '../data/rankingConfig';
import { isLocalTestHost } from '../app/testMode';
import type {
  RankingFinishInput,
  RankingFinishRequest,
  RankingFinishResponse,
  RankingGateway,
  RankingEntry,
  RankingFetchStatus,
  RankingSession,
  RankingSnapshot,
  RankingStartRequest,
  RankingStartResponse,
  RankingSubmitRequest,
  RankingSubmitResponse,
  RankingSubmission,
  RankingStatus,
} from '../types/ranking';
import type { StorageLike } from './SaveService';

export const RANKING_SESSION_KEY = 'kakomare-ranking-session-v1';
export const RANKING_PENDING_KEY = 'kakomare-ranking-pending-v1';
export const RANKING_START_PENDING_KEY = 'kakomare-ranking-start-pending-v1';

export interface RankingClientOptions {
  gateway?: RankingGateway;
  storage?: StorageLike | null;
  onChange?: (snapshot: RankingSnapshot) => void;
  preserveStoredRun?: boolean;
  /** Replaying an existing run must never allocate another start ID. */
  resumeExistingOnly?: boolean;
}

export class RankingError extends Error {
  public constructor(public readonly code: string, public readonly retryable: boolean, public readonly httpStatus?: number) {
    super(code);
    this.name = 'RankingError';
  }
}

interface RankingClientStorage {
  session: RankingSession | null;
  submission: RankingSubmission | null;
  startPending: RankingStartRequest | null;
}

function getStorage(): StorageLike | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function uuid(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch { /* fall through */ }
  // This value is an idempotency key, never a server-issued play_id.
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBoundedText(value: unknown, max = 160): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function storedSession(value: unknown): RankingSession | null {
  if (!isRecord(value) || !isBoundedText(value.startId) || !isBoundedText(value.playId) || !isBoundedText(value.displayName, 20) || !isBoundedText(value.gameSlug, 80) || !isBoundedText(value.clientVersion, 80) || !isBoundedText(value.ruleVersion, 120) || !isTimestamp(value.startedAt)) return null;
  return { startId: value.startId, playId: value.playId, displayName: value.displayName, gameSlug: value.gameSlug, clientVersion: value.clientVersion, ruleVersion: value.ruleVersion, startedAt: value.startedAt };
}

function storedSubmission(value: unknown): RankingSubmission | null {
  if (!isRecord(value) || !isBoundedText(value.submissionId) || !isBoundedText(value.playId) || !isBoundedText(value.displayName, 20) || !isBoundedText(value.gameSlug, 80) || !isBoundedText(value.clientVersion, 80) || !isBoundedText(value.ruleVersion, 120) || typeof value.score !== 'number' || !Number.isSafeInteger(value.score) || value.score < 0 || !isBoundedText(value.resultType, 40) || !isTimestamp(value.createdAt) || typeof value.attemptCount !== 'number' || !Number.isSafeInteger(value.attemptCount) || value.attemptCount < 0 || value.attemptCount > 1000 || typeof value.finishAcknowledged !== 'boolean' || !isScoreBreakdown(value.scoreBreakdown)) return null;
  const reachedWave = typeof value.reachedWave === 'number' && Number.isInteger(value.reachedWave)
    ? value.reachedWave
    : reachedWaveFromSurvivalTime(value.scoreBreakdown.survivalTimeSeconds ?? 0);
  if (reachedWave < 1 || reachedWave > 30) return null;
  return { submissionId: value.submissionId, playId: value.playId, displayName: value.displayName, gameSlug: value.gameSlug, clientVersion: value.clientVersion, ruleVersion: value.ruleVersion, score: value.score, reachedWave, resultType: value.resultType, createdAt: value.createdAt, attemptCount: value.attemptCount, finishAcknowledged: value.finishAcknowledged, scoreBreakdown: { ...value.scoreBreakdown } };
}

function isScoreBreakdown(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'number' && Number.isSafeInteger(item) && item >= 0);
}

function parseRankingEntry(value: unknown): RankingEntry {
  if (!isRecord(value)
    || typeof value.rank_no !== 'number' || !Number.isSafeInteger(value.rank_no) || value.rank_no < 1
    || !isBoundedText(value.display_name, 20)
    || (value.first_score !== null && (typeof value.first_score !== 'number' || !Number.isSafeInteger(value.first_score) || value.first_score < 0))
    || typeof value.best_score !== 'number' || !Number.isSafeInteger(value.best_score) || value.best_score < 0
    || typeof value.play_count !== 'number' || !Number.isSafeInteger(value.play_count) || value.play_count < 1
    || !isTimestamp(value.updated_at)) throw new RankingError('invalid_ranking_entry', false);
  return {
    rank: value.rank_no,
    displayName: value.display_name,
    firstScore: value.first_score,
    bestScore: value.best_score,
    playCount: value.play_count,
    updatedAt: value.updated_at,
  };
}

function storedStart(value: unknown): RankingStartRequest | null {
  if (!isRecord(value) || !isBoundedText(value.startId) || !isBoundedText(value.displayName, 20) || !isBoundedText(value.gameSlug, 80) || !isBoundedText(value.clientVersion, 80) || !isBoundedText(value.ruleVersion, 120)) return null;
  return { startId: value.startId, displayName: value.displayName, gameSlug: value.gameSlug, clientVersion: value.clientVersion, ruleVersion: value.ruleVersion };
}

export class UnavailableRankingGateway implements RankingGateway {
  public async startPlay(_request: RankingStartRequest): Promise<RankingStartResponse> {
    throw new RankingError('ranking_endpoint_unconfigured', false);
  }
  public async finishPlay(_request: RankingFinishRequest): Promise<RankingFinishResponse> {
    throw new RankingError('ranking_endpoint_unconfigured', false);
  }
  public async submitScore(_request: RankingSubmitRequest): Promise<RankingSubmitResponse> {
    throw new RankingError('ranking_endpoint_unconfigured', false);
  }
  public async getBestRanking(_gameSlug: string, _limit: number): Promise<RankingEntry[]> {
    throw new RankingError('ranking_endpoint_unconfigured', false);
  }
}

interface HttpRankingGatewayOptions {
  endpoint: string;
  publishableKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
}

const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const isInt4 = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;

/** REST adapter for the approved RPC contract. It is opt-in and never reads a service key. */
export class HttpRankingGateway implements RankingGateway {
  private readonly endpoint: string;
  private readonly publishableKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  public constructor(options: HttpRankingGatewayOptions) {
    this.endpoint = options.endpoint.replace(/\/$/, '');
    this.publishableKey = options.publishableKey;
    this.timeoutMs = options.timeoutMs ?? RANKING_CONFIG.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public startPlay(request: RankingStartRequest): Promise<RankingStartResponse> {
    return this.rpc(RANKING_CONFIG.startRpc, {
      p_start_id: request.startId,
      p_display_name: request.displayName,
      p_game_slug: request.gameSlug,
      p_client_version: request.clientVersion,
    }, { keepalive: true }).then((value) => {
      if (!isRecord(value) || value.accepted !== true || !isUuid(value.play_id) || value.start_id !== request.startId || value.game_slug !== request.gameSlug || value.client_version !== request.clientVersion || value.display_name !== request.displayName || value.normalized_name !== request.displayName || typeof value.duplicate !== 'boolean') throw new RankingError('invalid_start_response', true);
      return { accepted: true, playId: value.play_id, gameSlug: value.game_slug, clientVersion: value.client_version };
    });
  }

  public finishPlay(request: RankingFinishRequest): Promise<RankingFinishResponse> {
    return this.rpc(RANKING_CONFIG.finishRpc, {
      p_play_id: request.playId,
      p_display_name: request.displayName,
      p_game_slug: request.gameSlug,
      p_result_type: request.resultType,
      p_reached_wave: request.reachedWave,
      p_score: request.score,
      p_client_version: request.clientVersion,
      p_ranking_score: request.score,
    }).then((value) => {
      if (!isRecord(value) || value.accepted !== true || value.play_id !== request.playId || value.game_slug !== request.gameSlug || value.result_type !== request.resultType || value.reached_wave !== request.reachedWave || value.score !== request.score || typeof value.duplicate !== 'boolean') throw new RankingError('invalid_finish_response', true);
      return { accepted: true, playId: value.play_id };
    });
  }

  public submitScore(request: RankingSubmitRequest): Promise<RankingSubmitResponse> {
    return this.rpc(RANKING_CONFIG.scoreRpc, {
      p_play_id: request.playId,
      p_submission_id: request.submissionId,
      p_display_name: request.displayName,
      p_game_slug: request.gameSlug,
      p_score: request.score,
      p_client_version: request.clientVersion,
    }, undefined, true).then((value) => {
      if (!isRecord(value) || value.accepted !== true || !isUuid(value.result_submission_id) || !isUuid(value.result_play_id) || value.result_submission_id !== request.submissionId || value.result_play_id !== request.playId || (typeof value.result_display_name !== 'string' || !value.result_display_name.trim() || [...value.result_display_name].length > 20 || (value.was_duplicate === false && value.result_display_name !== request.displayName)) || value.result_normalized_name !== request.displayName || !isInt4(value.result_first_score) || !isInt4(value.result_best_score) || !isInt4(value.result_play_count) || value.result_play_count < 1 || typeof value.is_first_play !== 'boolean' || typeof value.is_new_best !== 'boolean' || typeof value.was_duplicate !== 'boolean') throw new RankingError('invalid_submit_response', true);
      return { accepted: true, submissionId: value.result_submission_id, playId: value.result_play_id, gameSlug: request.gameSlug, clientVersion: request.clientVersion, score: request.score };
    });
  }

  public getBestRanking(gameSlug: string, limit: number): Promise<RankingEntry[]> {
    if (!isBoundedText(gameSlug, 80) || !Number.isSafeInteger(limit) || limit < 1 || limit > 30) {
      return Promise.reject(new RankingError('invalid_ranking_request', false));
    }
    return this.rpcRows(RANKING_CONFIG.bestRankingRpc, {
      p_game_slug: gameSlug,
      p_limit: limit,
    }).then((rows) => rows.map(parseRankingEntry));
  }

  private async rpc(name: string, body: unknown, options?: Pick<RequestInit, 'keepalive'>, table = false): Promise<unknown> {
    const parsed = await this.requestRpc(name, body, options);
    if (table ? !Array.isArray(parsed) || parsed.length !== 1 : Array.isArray(parsed)) throw new RankingError('invalid_rpc_payload', true);
    const value = table ? (parsed as unknown[])[0] : parsed;
    if (!isRecord(value)) throw new RankingError('invalid_rpc_payload', true);
    // A declared server rejection is not an ambiguous transport/ACK failure.
    if (value.accepted === false) throw new RankingError('server_rejected', false);
    return value;
  }

  private async rpcRows(name: string, body: unknown): Promise<unknown[]> {
    const parsed = await this.requestRpc(name, body);
    if (!Array.isArray(parsed)) throw new RankingError('invalid_rpc_payload', false);
    return parsed;
  }

  private async requestRpc(name: string, body: unknown, options?: Pick<RequestInit, 'keepalive'>): Promise<unknown> {
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl.call(globalThis, `${this.endpoint}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: this.publishableKey, Authorization: `Bearer ${this.publishableKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
        ...options,
      });
      const parsed: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new RankingError(`http_${response.status}`, response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500, response.status);
      return parsed;
    } catch (error) {
      if (error instanceof RankingError) throw error;
      throw new RankingError(error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'network_error', true);
    } finally {
      globalThis.clearTimeout(timeout);
    }
  }
}

export function createBrowserRankingGateway(): RankingGateway {
  if (typeof globalThis.location !== 'undefined' && isLocalTestHost(globalThis.location.hostname)) return new UnavailableRankingGateway();
  const config = (globalThis as typeof globalThis & { __KAKOMARE_RANKING__?: { endpoint?: string; publishableKey?: string } }).__KAKOMARE_RANKING__;
  if (!config?.endpoint || !config.publishableKey) return new UnavailableRankingGateway();
  return new HttpRankingGateway({ endpoint: config.endpoint, publishableKey: config.publishableKey });
}

export class RankingClient {
  private readonly storage: StorageLike | null;
  private readonly gateway: RankingGateway;
  private readonly onChange?: (snapshot: RankingSnapshot) => void;
  private readonly preserveStoredRun: boolean;
  private readonly resumeExistingOnly: boolean;
  private session: RankingSession | null;
  private submission: RankingSubmission | null;
  private startPending: RankingStartRequest | null;
  private status: RankingStatus = 'idle';
  private diagnosticCode: string | undefined;
  private inFlight = false;
  private startSequence = 0;
  private malformedStorage = false;
  private topRanking: RankingEntry[] = [];
  private topRankingStatus: RankingFetchStatus = 'idle';
  private topRankingInFlight: Promise<RankingSnapshot> | null = null;
  private rankingReadSequence = 0;

  public constructor(options: RankingClientOptions = {}) {
    this.storage = options.storage === undefined ? getStorage() : options.storage;
    this.gateway = options.gateway ?? createBrowserRankingGateway();
    this.onChange = options.onChange;
    this.preserveStoredRun = options.preserveStoredRun ?? false;
    this.resumeExistingOnly = options.resumeExistingOnly ?? false;
    const loaded = this.readStorage();
    this.session = loaded.session;
    this.submission = loaded.submission;
    this.startPending = loaded.startPending;
    if (this.submission) this.status = 'retryable_failed';
  }

  public snapshot(): RankingSnapshot {
    return {
      status: this.status,
      session: this.session ? { ...this.session } : null,
      submission: this.submission ? { ...this.submission } : null,
      topRanking: this.topRanking.map((entry) => ({ ...entry })),
      topRankingStatus: this.topRankingStatus,
      ...(this.diagnosticCode ? { diagnosticCode: this.diagnosticCode } : {}),
    };
  }

  public async loadTopRanking(fresh = false): Promise<RankingSnapshot> {
    if (this.topRankingInFlight && !fresh) return this.topRankingInFlight;
    this.topRankingStatus = 'loading';
    this.emit();
    const sequence = ++this.rankingReadSequence;
    const request = (async (): Promise<RankingSnapshot> => {
      try {
        const rows = await this.gateway.getBestRanking(RANKING_CONFIG.representativeSlug, 30);
        if (sequence !== this.rankingReadSequence) return this.snapshot();
        this.topRanking = rows;
        this.topRankingStatus = 'loaded';
      } catch {
        if (sequence !== this.rankingReadSequence) return this.snapshot();
        this.topRanking = [];
        this.topRankingStatus = 'failed';
      }
      this.emit();
      return this.snapshot();
    })();
    this.topRankingInFlight = request;
    try {
      return await request;
    } finally {
      if (this.topRankingInFlight === request) this.topRankingInFlight = null;
    }
  }

  public async start(displayName: string): Promise<RankingSnapshot> {
    if (this.preserveStoredRun && this.malformedStorage) return this.fail('invalid_saved_ranking_state', false);
    const normalized = displayName.trim();
    if ([...normalized].length < 1 || [...normalized].length > 20) return this.fail('invalid_display_name', false);
    if (this.submission) {
      // A pending submission belongs to the previous finished run. Keep it
      // durable for retry, but never carry its server-issued session into a
      // new local run or checkpoint.
      this.session = null;
      this.removeSession();
      return this.fail('pending_submission_exists', true);
    }
    if (this.session && this.session.displayName === normalized && this.session.gameSlug === RANKING_CONFIG.representativeSlug
      && (this.preserveStoredRun || this.session.clientVersion === RANKING_CONFIG.clientVersion && this.session.ruleVersion === RANKING_CONFIG.ruleVersion)) return this.snapshot();
    const pending = this.startPending && this.startPending.displayName === normalized
      && this.startPending.gameSlug === RANKING_CONFIG.representativeSlug
      && (this.preserveStoredRun || this.startPending.clientVersion === RANKING_CONFIG.clientVersion && this.startPending.ruleVersion === RANKING_CONFIG.ruleVersion)
      ? this.startPending : null;
    if (this.resumeExistingOnly && !pending) return this.fail('missing_saved_start', false);
    const startId = pending?.startId ?? uuid();
    const request: RankingStartRequest = pending ? { ...pending } : { startId, displayName: normalized, gameSlug: RANKING_CONFIG.representativeSlug, clientVersion: RANKING_CONFIG.clientVersion, ruleVersion: RANKING_CONFIG.ruleVersion };
    this.startPending = request;
    if (!this.persistStartPending() && this.preserveStoredRun) return this.fail('start_storage_unavailable', true);
    const sequence = ++this.startSequence;
    try {
      const response = await this.gateway.startPlay(request);
      if (sequence !== this.startSequence) return this.snapshot();
      this.assertStart(response, request);
      this.session = { startId, playId: response.playId, displayName: normalized, gameSlug: request.gameSlug, clientVersion: request.clientVersion, ruleVersion: request.ruleVersion, startedAt: new Date().toISOString() };
      this.submission = null;
      this.startPending = null;
      this.status = 'idle';
      this.diagnosticCode = undefined;
      if (this.persistSession()) this.removeStartPending();
      this.emit();
    } catch (error) { if (sequence !== this.startSequence) return this.snapshot(); return this.failFromError(error); }
    return this.snapshot();
  }

  /** Begin a new ranking-eligible run. A repeated `start` remains idempotent. */
  public beginGuest(): RankingSnapshot {
    ++this.startSequence;
    this.session = null; this.startPending = null;
    this.removeSession(); this.removeStartPending();
    if (!this.submission) { this.status = 'idle'; this.diagnosticCode = 'guest_run'; }
    this.emit();
    return this.snapshot();
  }

  public async begin(displayName: string): Promise<RankingSnapshot> {
    if (!displayName.trim()) return this.beginGuest();
    ++this.startSequence;
    this.startPending = null; this.removeStartPending();
    // A retryable result is durable state. Never discard it merely because the
    // player starts another local run; the original submission_id and score
    // must remain available for a safe retry.
    if (this.submission) {
      this.session = null;
      this.removeSession();
      return this.fail('pending_submission_exists', true);
    }
    this.session = null;
    this.status = 'idle';
    this.diagnosticCode = undefined;
    this.topRanking = [];
    this.topRankingStatus = 'idle';
    this.removeSession();
    this.emit();
    return this.start(displayName);
  }

  public async retryStart(displayName = this.startPending?.displayName ?? ''): Promise<RankingSnapshot> {
    return this.start(displayName);
  }

  /** Reattach a server-issued session stored alongside an unfinished run. */
  public restoreSession(session: RankingSession, displayName: string): RankingSnapshot {
    ++this.startSequence;
    const normalized = displayName.trim();
    if (this.submission) return this.fail('pending_submission_exists', true);
    if (!storedSession(session) || session.displayName !== normalized || session.gameSlug !== RANKING_CONFIG.representativeSlug
      || session.clientVersion !== RANKING_CONFIG.clientVersion || session.ruleVersion !== RANKING_CONFIG.ruleVersion) return this.fail('invalid_saved_session', false);
    this.session = { ...session };
    this.startPending = null;
    this.status = 'idle';
    this.diagnosticCode = undefined;
    if (this.persistSession()) this.removeStartPending();
    this.emit();
    return this.snapshot();
  }

  public async finish(input: RankingFinishInput): Promise<RankingSnapshot> {
    if (this.preserveStoredRun && this.malformedStorage) return this.fail('invalid_saved_ranking_state', false);
    if (this.status === 'submitted') return this.snapshot();
    const session = this.session;
    if (!session || !input.playId || input.playId !== session.playId) return this.fail('missing_server_play_id', false);
    const result = input.result;
    if (result.stageId !== 'endless' || (result.outcome !== 'victory' && result.outcome !== 'defeat') || typeof result.retired !== 'boolean'
      || !Number.isFinite(result.score) || !Number.isSafeInteger(result.kills) || result.kills < 0 || !Number.isSafeInteger(result.bossesDefeated) || result.bossesDefeated < 0
      || !Number.isFinite(result.survivalTime) || result.survivalTime < 0 || !Number.isFinite(result.coreRemaining) || result.coreRemaining < 0) return this.fail('invalid_result_payload', false);
    if (result.retired) return this.fail('retire_not_eligible', false);
    const resultType = result.outcome === 'victory' ? 'clear' : 'game_over';
    const entry = RANKING_MANIFEST.ranking_entries.find((candidate) => candidate.game_slug === session.gameSlug);
    if (!entry || !entry.ranked_results.includes(resultType)) return this.fail('result_not_ranked', false);
    const score = Math.round(result.score);
    if (!Number.isSafeInteger(score) || score < entry.score_min || score > entry.score_max) return this.fail('score_out_of_range', false);
    const normalizedName = input.displayName.trim();
    if (normalizedName !== session.displayName) return this.fail('display_name_conflict', false);
    const breakdown = scoreBreakdown(result);
    if (!isScoreBreakdown(breakdown)) return this.fail('invalid_score_breakdown', false);
    const reachedWave = reachedWaveFromSurvivalTime(result.survivalTime);
    if (!this.submission) {
      this.submission = {
        submissionId: uuid(),
        playId: session.playId,
        displayName: normalizedName,
        gameSlug: session.gameSlug,
        clientVersion: session.clientVersion,
        ruleVersion: session.ruleVersion,
        score,
        reachedWave,
        resultType,
        createdAt: new Date().toISOString(),
        attemptCount: 0,
        finishAcknowledged: false,
        scoreBreakdown: breakdown,
      };
      this.persistSubmission();
    } else if (this.submission.score !== score || this.submission.reachedWave !== reachedWave || this.submission.resultType !== resultType || this.submission.playId !== session.playId
      || this.submission.displayName !== normalizedName || !sameBreakdown(this.submission.scoreBreakdown, breakdown)) return this.fail('submission_payload_conflict', false);
    await this.transmit(result);
    return this.snapshot();
  }

  public async retry(result?: BattleResultLike): Promise<RankingSnapshot> {
    if (this.status !== 'retryable_failed' || !this.submission) return this.snapshot();
    await this.transmit(result);
    return this.snapshot();
  }

  private async transmit(_result?: BattleResultLike): Promise<void> {
    if (!this.submission || this.inFlight) return;
    this.inFlight = true;
    this.status = 'submitting';
    this.diagnosticCode = undefined;
    this.submission = { ...this.submission, attemptCount: this.submission.attemptCount + 1 };
    if (!this.persistSubmission() && this.preserveStoredRun) { this.inFlight = false; this.fail('submission_storage_unavailable', true); return; }
    const submission = this.submission;
    const breakdown = { ...this.submission.scoreBreakdown };
    try {
      if (!submission.finishAcknowledged) {
        const finishResponse = await this.gateway.finishPlay({ playId: submission.playId, displayName: submission.displayName, gameSlug: submission.gameSlug, clientVersion: submission.clientVersion, ruleVersion: submission.ruleVersion, resultType: submission.resultType, reachedWave: submission.reachedWave, score: submission.score, scoreBreakdown: breakdown });
        this.assertFinish(finishResponse, submission.playId);
        submission.finishAcknowledged = true;
        this.submission = { ...submission };
        this.persistSubmission();
      }
      const response = await this.gateway.submitScore({ submissionId: submission.submissionId, playId: submission.playId, displayName: submission.displayName, gameSlug: submission.gameSlug, clientVersion: submission.clientVersion, ruleVersion: submission.ruleVersion, resultType: submission.resultType, score: submission.score, scoreBreakdown: breakdown });
      this.assertSubmit(response, submission);
      this.status = 'submitted';
      this.diagnosticCode = undefined;
      this.removePendingSubmission();
      this.submission = null;
      this.emit();
    } catch (error) {
      this.failFromError(error);
    } finally {
      this.inFlight = false;
    }
  }

  private assertStart(response: RankingStartResponse, request: RankingStartRequest): void {
    if (response.accepted !== true || !response.playId || response.gameSlug !== request.gameSlug || response.clientVersion !== request.clientVersion) throw new RankingError('invalid_start_contract', false);
  }
  private assertFinish(response: RankingFinishResponse, playId: string): void { if (response.accepted !== true || response.playId !== playId) throw new RankingError('invalid_finish_contract', false); }
  private assertSubmit(response: RankingSubmitResponse, submission: RankingSubmission): void { if (response.accepted !== true || response.submissionId !== submission.submissionId || response.playId !== submission.playId || response.gameSlug !== submission.gameSlug || response.clientVersion !== submission.clientVersion || response.score !== submission.score) throw new RankingError('invalid_submit_contract', false); }

  private fail(code: string, retryable: boolean): RankingSnapshot { this.status = retryable ? 'retryable_failed' : 'permanent_failed'; this.diagnosticCode = code; this.emit(); return this.snapshot(); }
  private failFromError(error: unknown): RankingSnapshot { if (error instanceof RankingError) return this.fail(error.code, error.retryable); return this.fail('ranking_error', true); }
  private emit(): void { this.onChange?.(this.snapshot()); }

  private readStorage(): RankingClientStorage {
    if (!this.storage) return { session: null, submission: null, startPending: null };
    try {
      const sessionRaw = this.storage.getItem(RANKING_SESSION_KEY);
      const pendingRaw = this.storage.getItem(RANKING_PENDING_KEY);
      const startRaw = this.storage.getItem(RANKING_START_PENDING_KEY);
      const values = { session: sessionRaw ? storedSession(JSON.parse(sessionRaw)) : null, submission: pendingRaw ? storedSubmission(JSON.parse(pendingRaw)) : null, startPending: startRaw ? storedStart(JSON.parse(startRaw)) : null };
      this.malformedStorage = Boolean(sessionRaw && !values.session || pendingRaw && !values.submission || startRaw && !values.startPending);
      return values;
    } catch { this.malformedStorage = true; return { session: null, submission: null, startPending: null }; }
  }
  private persistSession(): boolean { try { if (!this.storage) return false; this.storage.setItem(RANKING_SESSION_KEY, JSON.stringify(this.session)); return true; } catch { return false; } }
  private persistSubmission(): boolean { try { if (!this.storage || !this.submission) return false; this.storage.setItem(RANKING_PENDING_KEY, JSON.stringify(this.submission)); return true; } catch { return false; } }
  private removePendingSubmission(): void { try { this.storage?.removeItem(RANKING_PENDING_KEY); } catch { /* best effort */ } }
  private persistStartPending(): boolean { try { if (!this.storage || !this.startPending) return false; this.storage.setItem(RANKING_START_PENDING_KEY, JSON.stringify(this.startPending)); return true; } catch { return false; } }
  private removeStartPending(): void { try { this.storage?.removeItem(RANKING_START_PENDING_KEY); } catch { /* best effort */ } }
  private removeSession(): void { try { this.storage?.removeItem(RANKING_SESSION_KEY); } catch { /* best effort */ } }
}

type BattleResultLike = RankingFinishInput['result'];

function scoreBreakdown(result: BattleResultLike): Record<string, number> {
  return {
    kills: Math.max(0, Math.round(result.kills)),
    bossesDefeated: Math.max(0, Math.round(result.bossesDefeated)),
    survivalTimeSeconds: Math.max(0, Math.round(result.survivalTime)),
    coreRemaining: Math.max(0, Math.round(result.coreRemaining)),
  };
}

/** The shared lab contract calls this field reached_wave. Kakomare has no
 * discrete waves, so each five-minute endless danger tier occupies one slot. */
function reachedWaveFromSurvivalTime(seconds: number): number {
  return Math.min(30, Math.max(1, Math.floor(Math.max(0, seconds) / 300) + 1));
}

function sameBreakdown(first: Record<string, number>, second: Record<string, number>): boolean {
  const firstKeys = Object.keys(first).sort();
  const secondKeys = Object.keys(second).sort();
  return firstKeys.length === secondKeys.length && firstKeys.every((key, index) => key === secondKeys[index] && first[key] === second[key]);
}
