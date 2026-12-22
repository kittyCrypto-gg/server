import path from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Express, Request, Response } from "express";
import * as protobuf from "protobufjs";
import { MutexProtoBuffStore, ProtoBuffObjectCodec } from "./mutexPBstore";

const schema = `
syntax = "proto3";
message Results {
  uint64 completed = 1;
  uint64 correct = 2;
  uint64 countryOnly = 3;
  uint64 incorrect = 4;
  uint64 countryCorrect = 5;
}
message Answer {
  string questionId = 1;
  double value = 2;
  string source = 3;
  string prompt = 4;
  string yesHypothesis = 5;
  string noHypothesis = 6;
  double yes = 7;
  double no = 8;
  string text = 9;
  bool textConsent = 10;
}
message Guess { string country = 1; double score = 2; }
message CityGuess { string city = 1; double score = 2; }
message Feedback {
  uint32 schema = 1;
  string version = 2;
  string country = 3;
  string city = 4;
  repeated Answer answers = 5;
  repeated Guess guesses = 6;
  repeated CityGuess cityGuesses = 7;
  string predictedCountry = 8;
  string predictedCity = 9;
  bool consent = 10;
  string consentVersion = 11;
  string receipt = 12;
  uint64 expiresAt = 13;
  string modelRevision = 14;
}
message FeedbackStore { repeated Feedback records = 1; }
`;
const root = protobuf.parse(schema).root;
const resultKeys = ["completed", "correct", "countryOnly", "incorrect", "countryCorrect"] as const;
type ResultKey = typeof resultKeys[number];
type Results = Record<ResultKey, number>;
type Data = Record<string, unknown>;
type Answer = { questionId: string; value: number; source: string; prompt: string; yesHypothesis: string; noHypothesis: string; yes: number; no: number; text: string; textConsent: boolean };
type Guess = { country: string; score: number };
type CityGuess = { city: string; score: number };
type Feedback = {
    schema: number; version: string; country: string; city: string; answers: Answer[];
    guesses: Guess[]; cityGuesses: CityGuess[]; predictedCountry: string; predictedCity: string;
    consent: boolean; consentVersion: string; receipt: string; expiresAt: number; modelRevision: string;
};
type FeedbackStore = { records: Feedback[] };
const retentionMs = 180 * 24 * 60 * 60 * 1000;
const maxRecords = 10000;
const consentVersion = "2026-12-22";
const questionIds = new Set("power water car flats school heat ac bars fuel cash schoolclean solo storage train quake family savings sunday market mall metro daylight snow cover urbanextent urbandensity coldwinter dryseason hotseason centre".split(" "));
const allowedOrigins = new Set(["https://app.kittycrow.dev", "https://app.kittycrypto.gg", "https://kitty-crow.github.io"]);

function object(value: unknown): Data {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid object");
    return value as Data;
}
function string(value: unknown, max: number): string {
    if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value)) throw new Error("Invalid text");
    return value.trim();
}
function location(value: unknown): string {
    const name = string(value, 120);
    if (name && !/^[\p{L}\p{M}\p{N} .,'’()\-]+$/u.test(name)) throw new Error("Invalid settlement");
    return name;
}
function country(value: unknown, optional = false): string {
    const code = string(value, 2);
    if (!(optional && !code) && !/^[A-Z]{2}$/.test(code)) throw new Error("Invalid country");
    return code;
}
function score(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new Error("Invalid score");
    return value;
}
function array<T>(value: unknown, max: number, parse: (value: unknown) => T): T[] {
    if (!Array.isArray(value) || value.length > max) throw new Error("Invalid array");
    return value.map(parse);
}
function answer(value: unknown): Answer {
    const row = object(value);
    const questionId = string(row.questionId, 30);
    const source = string(row.source, 10);
    const text = string(row.text, 500);
    const textConsent = row.textConsent === true;
    if (!questionIds.has(questionId) || !["yes", "no", "skip", "written"].includes(source) || (textConsent && source !== "written") || (text && !textConsent)) throw new Error("Invalid answer");
    return { questionId, source, text, textConsent, value: score(row.value), prompt: string(row.prompt, 500), yesHypothesis: string(row.yesHypothesis, 300), noHypothesis: string(row.noHypothesis, 300), yes: score(row.yes), no: score(row.no) };
}
function guess(value: unknown): Guess {
    const row = object(value);
    return { country: country(row.country), score: score(row.score) };
}
function cityGuess(value: unknown): CityGuess {
    const row = object(value);
    return { city: location(row.city), score: score(row.score) };
}
function parseFeedback(value: unknown): Feedback {
    const row = object(value);
    if (row.schema !== 1 || row.consent !== true || row.consentVersion !== consentVersion) throw new Error("Explicit consent required");
    const answers = array(row.answers, 20, answer);
    if (!answers.length || new Set(answers.map(a => a.questionId)).size !== answers.length) throw new Error("Invalid answers");
    return {
        schema: 1, consent: true, consentVersion, version: string(row.version, 40), modelRevision: string(row.modelRevision, 100),
        country: country(row.country), city: location(row.city), answers,
        guesses: array(row.guesses, 3, guess), cityGuesses: array(row.cityGuesses, 3, cityGuess),
        predictedCountry: country(row.predictedCountry, true), predictedCity: location(row.predictedCity),
        receipt: randomUUID(), expiresAt: Date.now() + retentionMs
    };
}
function store<T extends Record<string, unknown>>(directory: string, filename: string, message: string, initialValue: () => T): MutexProtoBuffStore<T> {
    return new MutexProtoBuffStore({
        filePath: path.join(directory, filename), initialValue, fileMode: 0o600, dirMode: 0o700, corruptionPolicy: "throw",
        codec: new ProtoBuffObjectCodec<T>({ messageType: root.lookupType(message), conversionOptions: { longs: Number, defaults: true, arrays: true } })
    });
}
export class CountryGuessStores {
    private readonly results: MutexProtoBuffStore<Results>;
    private readonly feedback: MutexProtoBuffStore<FeedbackStore>;
    public constructor(directory: string) {
        this.results = store(directory, "results.pb", "Results", () => ({ completed: 0, correct: 0, countryOnly: 0, incorrect: 0, countryCorrect: 0 }));
        this.feedback = store<FeedbackStore>(directory, "feedback.pb", "FeedbackStore", () => ({ records: [] }));
    }
    public async recordResult(value: unknown): Promise<void> {
        const row = object(value);
        const key = resultKeys.find(item => item === row.outcome);
        if (!key || Object.keys(row).length !== 1) throw new Error("Invalid result");
        await this.results.update(current => ({ ...current, [key]: current[key] + 1 }));
    }
    public async statistics(): Promise<Results> {
        return this.results.read();
    }
    public async submit(value: unknown): Promise<string> {
        const record = parseFeedback(value);
        await this.feedback.update(current => ({ records: [...current.records.filter(row => row.expiresAt > Date.now()), record].slice(-maxRecords) }));
        return record.receipt;
    }
    public async purge(): Promise<void> {
        const current = await this.feedback.read();
        if (current.records.some(row => row.expiresAt <= Date.now())) {
            await this.feedback.update(state => ({ records: state.records.filter(row => row.expiresAt > Date.now()) }));
        }
    }
    public async exportFeedback(): Promise<Omit<Feedback, "receipt" | "expiresAt">[]> {
        await this.purge();
        const current = await this.feedback.read();
        return current.records.filter(row => row.expiresAt > Date.now()).map(({ receipt, expiresAt, ...record }) => record);
    }
    public async withdraw(value: unknown): Promise<void> {
        const receipt = string(object(value).receipt, 36);
        if (!/^[0-9a-f-]{36}$/i.test(receipt)) throw new Error("Invalid receipt");
        await this.feedback.update(current => ({ records: current.records.filter(row => row.receipt !== receipt && row.expiresAt > Date.now()) }));
    }
}
function authorised(req: Request, token: string): boolean {
    if (!token) return false;
    const expected = Buffer.from("Bearer " + token);
    const actual = Buffer.from(req.get("Authorization") ?? "");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}
// No IP-based persistent rate limit, cookies, or per-player tracking.
function globalBudget(max: number): () => boolean {
    let start = Date.now();
    let count = 0;
    return () => {
        if (Date.now() - start >= 60_000) { start = Date.now(); count = 0; }
        count += 1;
        return count <= max;
    };
}
export function registerCountryGuessRoutes(app: Express, stores: CountryGuessStores, exportToken: string): void {
    const prefix = "/guess-your-country";
    const resultBudget = globalBudget(600);
    const feedbackBudget = globalBudget(60);
    const write = (budget: () => boolean, action: (body: unknown) => Promise<unknown>) => async (req: Request, res: Response) => {
        res.setHeader("Cache-Control", "no-store");
        const origin = req.get("Origin");
        if (origin && !allowedOrigins.has(origin)) { res.status(403).json({ error: "Forbidden origin" }); return; }
        if (!req.is("application/json")) { res.status(415).json({ error: "JSON required" }); return; }
        if (!budget()) { res.status(429).json({ error: "Retry later" }); return; }
        try {
            const result = await action(req.body);
            res.json({ ok: true, result: result ?? null });
        } catch {
            res.status(400).json({ error: "Submission not accepted" });
        }
    };
    app.post(prefix + "/results", write(resultBudget, body => stores.recordResult(body)));
    app.get(prefix + "/results", async (_req, res) => {
        res.setHeader("Cache-Control", "no-store");
        try { res.json(await stores.statistics()); }
        catch { res.status(503).json({ error: "Statistics unavailable" }); }
    });
    app.post(prefix + "/feedback", write(feedbackBudget, body => stores.submit(body)));
    app.post(prefix + "/feedback/withdraw", write(feedbackBudget, body => stores.withdraw(body)));
    app.get(prefix + "/feedback", async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        if (!authorised(req, exportToken)) { res.status(403).json({ error: "Forbidden" }); return; }
        try { res.json(await stores.exportFeedback()); }
        catch { res.status(503).json({ error: "Feedback unavailable" }); }
    });
}
