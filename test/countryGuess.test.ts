import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { CountryGuessStores, registerCountryGuessRoutes } from "../src/countryGuess";

const directories: string[] = [];
async function createStores() {
    const directory = await mkdtemp(path.join(tmpdir(), "country-guess-"));
    directories.push(directory);
    return { directory, stores: new CountryGuessStores(directory) };
}
afterEach(async () => {
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});
const payload = {
    schema: 1, version: "0.1.0", modelRevision: "8b0ea66ab7b190bba77418ba03b67d69cfc9a1ee", country: "VE", city: "Caracas", consent: true, consentVersion: "2026-12-22",
    answers: [{ questionId: "snow", value: .15, source: "written", prompt: "Did snow settle?", yesHypothesis: "Snow was frequent", noHypothesis: "Snow was rare", yes: .1, no: .8, text: "It never snowed.", textConsent: true }],
    guesses: [{ country: "MX", score: .6 }], cityGuesses: [{ city: "Puebla", score: .2 }],
    predictedCountry: "MX", predictedCity: "Puebla"
};
test("concurrent result updates persist only aggregate outcome counts", async () => {
    const { directory, stores } = await createStores();
    await Promise.all(Array.from({ length: 12 }, () => stores.recordResult({ outcome: "completed" })));
    await stores.recordResult({ outcome: "countryOnly" });
    await expect(stores.recordResult({ outcome: "correct", ip: "secret" })).rejects.toThrow();
    expect(await new CountryGuessStores(directory).statistics()).toEqual({ completed: 12, correct: 0, countryOnly: 1, incorrect: 0, countryCorrect: 0 });
});
test("feedback requires consent, keeps private training data and supports withdrawal", async () => {
    const { directory, stores } = await createStores();
    await expect(stores.submit({ ...payload, consent: false })).rejects.toThrow();
    await expect(stores.submit({ ...payload, answers: [payload.answers[0], payload.answers[0]] })).rejects.toThrow();
    const receipt = await stores.submit({ ...payload, ip: "not stored" });
    const reopened = new CountryGuessStores(directory);
    expect(await reopened.exportFeedback()).toEqual([payload]);
    expect((await reopened.statistics()).completed).toBe(0);
    await reopened.withdraw({ receipt });
    expect(await reopened.exportFeedback()).toEqual([]);
});
test("HTTP exposes aggregate stats but protects training export", async () => {
    const { stores } = await createStores();
    const app = express();
    app.use(express.json());
    registerCountryGuessRoutes(app, stores, "test-private-secret");
    const server = app.listen(0, "127.0.0.1");
    try {
        await new Promise<void>(resolve => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("No HTTP address");
        const url = "http://127.0.0.1:" + address.port + "/guess-your-country";
        const post = (route: string, data: object, origin = "https://app.kittycrow.dev") => fetch(url + route, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(data) });
        expect((await post("/results", { outcome: "completed" })).status).toBe(200);
        expect((await post("/results", { outcome: "completed" }, "https://other.example")).status).toBe(403);
        expect(await (await fetch(url + "/results")).json()).toEqual({ completed: 1, correct: 0, countryOnly: 0, incorrect: 0, countryCorrect: 0 });
        expect((await post("/feedback", payload)).status).toBe(200);
        expect((await fetch(url + "/feedback")).status).toBe(403);
        expect(await (await fetch(url + "/feedback", { headers: { Authorization: "Bearer test-private-secret" } })).json()).toEqual([payload]);
    } finally { server.close(); }
});
