import HttpStatus from 'http-status-codes'

import type { FastifyHttp2Instance } from './main.js'
import type { Message } from './handlers.js'

const MAX_RECENT_TURNS = 20             // newest turns served verbatim from retrieveHistory,
                                        // lower it for smaller demo conversations
const MAX_FALLBACK_TURNS = 200          // newest turns served when recall is unavailable
const MAX_VECTOR_LEG_CANDIDATES = 48    // vector leg candidate depth before selection
const MAX_RECALL_ITEMS = 24             // hydration cap; hard ceiling on recall bullets
const MAX_RECALL_CHARS = 16_000         // recall block budget in display chars (~4K tokens)
export const MAX_RECALL_ITEM_CHARS = 4000         // recalled user-utterance chars per turn
const MAX_MATCH_TERMS = 32                  // initial prompt words, incl. stop words, to match against
const RRF_K = 60                            // rrf formula's damping constant
const UNRANKED = Number.MAX_SAFE_INTEGER    // if a turn appears in one leg but not the other
const MAX_CONVICTION_RANK = 8               // conviction gate: single-leg always pass
const MAX_CONVICTION_ITEMS = 24             // max number of turns the gate may pass
const MAX_KEYWORD_LEG_CANDIDATES = 512      // max turns in keyword leg
const MMR_LAMBDA = 0.5                      // relevance/diversity weight in MMR selection

// OpenAI embeddings response: {"data": [{"embedding": [...], ...}, ...]}
type EmbeddingResponse = { data?: { embedding?: number[] }[] }

export function promptPlaintext(promptJson: string | Buffer): string {
    let parsed: unknown
    try { parsed = JSON.parse(promptJson.toString()) } catch { return '' }
    if (!Array.isArray(parsed)) return ''

    const utterances: string[] = []
    for (const raw of parsed) {
        if (raw === null || typeof raw !== 'object') continue
        const message = raw as { role?: unknown; content?: unknown }
        if (message.role !== 'user') continue
        const content = message.content
        if (typeof content === 'string') {
            if (content) utterances.push(content)
        } else if (Array.isArray(content)) {
            // array content (multimodal) yields its text parts
            for (const part of content) {
                if (part === null || typeof part !== 'object') continue
                const text = (part as { text?: unknown }).text
                if (typeof text === 'string' && text) utterances.push(text)
            }
        }
    }
    return utterances.join('\n')
}

let localEmbedChain: Promise<void> = Promise.resolve()
let embedLongInputWarned = false

export async function embedText(app: FastifyHttp2Instance, text: string): Promise<number[]> {
    const embed = app.runners.embed
    if (!embed) throw new Error('no embedding runner configured')

    // handle warn-once
	 const inputCap = embed.api === null ? 2_000 : 24_000
    if (!embedLongInputWarned && text.length > inputCap) {
        embedLongInputWarned = true
        console.warn(`embed input exceeds the ~${inputCap}-char embedder context; the tail is truncated or rejected by the embedder, not by this check`)
    }

    // handle local embed
        if (embed.api === null) {
        const run = localEmbedChain.then(async () =>
            ((await embed.session.embed([text]).next()).value ?? [])[0])
        localEmbedChain = run.then(() => undefined, () => undefined)
        const embedding = await Promise.race([
            run,
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('local embed timed out')), 15_000).unref()),
        ])
        return acceptEmbedding(embed.dim, embedding)
    }

    // handle cloud embed
    const fullUrl = new URL(`${embed.api.url}/v1/embeddings`)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (embed.api.key) headers['Authorization'] = `Bearer ${embed.api.key}`

    const response = await app.client.request({
        origin: fullUrl.origin,
        path: fullUrl.pathname + fullUrl.search,
        method: 'POST',
        headers,
        body: JSON.stringify({ model: embed.model, input: [text] }),
        headersTimeout: 15_000,
        bodyTimeout: 300_000,
    })
    if (response.statusCode !== HttpStatus.OK) {
        response.body?.destroy()
        throw new Error(`embedding runner returned ${response.statusCode}`)
    }

    const parsed = await response.body.json() as EmbeddingResponse
    return acceptEmbedding(embed.dim, parsed.data?.[0]?.embedding)
}

function acceptEmbedding(dim: number, embedding: number[] | undefined): number[] {
    if (!embedding || embedding.length !== dim) {
        throw new Error(`embedding dim ${embedding?.length ?? 0}, expected ${dim}`)
    }

    const norm = Math.sqrt(embedding.reduce((sum, v) => sum + v * v, 0))
    if (!Number.isFinite(norm) || norm <= 0) throw new Error(`degenerate embedding norm ${norm}`)
    for (let i = 0; i < embedding.length; i++) embedding[i] = embedding[i]! / norm
    return embedding
}

export function blobFromUnit(embedding: number[]): Buffer {
    const blob = Buffer.alloc(embedding.length * 4)
    embedding.forEach((value, idx) => blob.writeFloatLE(value, idx * 4))
    return blob
}

export function capRunes(text: string, cap: number): [string, number] {
    let builder = ''
    let count = 0
    for (const ch of text) {
        if (count === cap) break
        builder += ch
        count++
    }
    return [builder, count]
}

type Recall = { turnID: number; prompt: string }

export async function recallBlock(app: FastifyHttp2Instance, appID: string, prompt: string): Promise<{ recall: Recall[]; historyFloor: number }> {
    let recall: Recall[] = []
    try {
        const gate = app.sql.recallGate.get(appID, MAX_RECENT_TURNS + 1, MAX_RECENT_TURNS) as { count: number; scanFloor: number }
        if (gate.count <= MAX_RECENT_TURNS) {
            // 0..=MAX_RECENT_TURNS turns: the window serves everything, floor stays 0
            return { recall, historyFloor: 0 }
        }
        recall = await recallTurns(app, appID, prompt, gate.scanFloor)
        if (recall.length > 0) {
            return { recall, historyFloor: gate.scanFloor }
        }
    } catch (err: any) {
        console.error(`recall failed (serving the fallback window): ${err.message}`)
    }

    return { recall, historyFloor: (app.sql.recallGate.get(appID, MAX_FALLBACK_TURNS + 1, MAX_FALLBACK_TURNS) as { scanFloor: number }).scanFloor }
}

export function recallMessage(recall: Recall[]): Message {
    return {
        role: 'system',
        content: 'Semantic search results from earlier turns in this conversation matching current prompt:\n'
            + recall.map(item => `- [turn ${item.turnID}] ${item.prompt}\n`).join(''),
    }
}

// one hydrated recall candidate for use by MMR
type RecallCandidate = { turnID: number; prompt: string; cost: number; embedding: number[] | null }

function dotProduct(a: number[] | null, b: number[] | null): number {
    if (a === null || b === null) return 0
    let sum = 0
    for (let i = 0; i < Math.min(a.length, b.length); i++) sum += a[i]! * b[i]!
    return sum
}

async function recallTurns(app: FastifyHttp2Instance, appID: string, prompt: string, scanFloor: number): Promise<Recall[]> {
    const embedding = app.runners.embed === null || app.sql.recall === null
        ? []
        : await embedText(app, prompt).catch((err: any) => {
            console.error(`vector leg failed: ${err.message} (keyword-only recall)`)
            return [] as number[]
        })

    // run the two legs
    const matchQuery = buildMatchQuery(prompt)
    let vecIDs: number[] = []
    let kwIDs: number[] = []
    const legFailures: string[] = []

    // vector leg
    try {
        if (embedding.length > 0 && app.sql.recall !== null) {
            vecIDs = (app.sql.recall!.selectVectorLeg.all(blobFromUnit(embedding), appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES) as { rowid: number }[]).map(row => row.rowid)
        }
    } catch (err: any) { legFailures.push(`vector: ${err.message}`) }

    // keyword leg
    if (matchQuery) {
        try {
            kwIDs = (app.sql.selectKeywordLeg.all(matchQuery, appID, scanFloor, MAX_KEYWORD_LEG_CANDIDATES) as { rowid: number }[]).map(row => row.rowid)
        } catch (err: any) { legFailures.push(`keyword: ${err.message}`) }
    }
    
    if (legFailures.length === 2) throw new Error(legFailures.join('; '))
    if (legFailures.length) console.error(legFailures.join('; '))
    if (vecIDs.length === 0 && kwIDs.length === 0) return []

    // fuse and gate
	// conviction gate: top of either leg, or found on both legs
    const fusedList = rrfFuse(vecIDs, kwIDs)
        .filter(({ ranks }) => ranks[0] < MAX_CONVICTION_RANK || ranks[1] < MAX_CONVICTION_RANK
            || (ranks[0] !== UNRANKED && ranks[1] !== UNRANKED))
        .slice(0, MAX_CONVICTION_ITEMS)
        .map(({ turnID }) => turnID)
    if (fusedList.length === 0) return []

    // retrieve prompt and embedding and prepare recall candidates
	const rows = app.sql.hydrateRecall.all(JSON.stringify(fusedList)) as { turnID: number; prompt: Buffer; embedding: Buffer | null }[]

    const dim = app.runners.embed?.dim ?? 0

    // hydrated turn, plus embedding for use by MMR
    const fusedTurns = new Map(rows.map(row => [row.turnID, row]))

    // prepare RecallCandidate
    const candidates: RecallCandidate[] = []
    for (const turnID of fusedList) {
        const row = fusedTurns.get(turnID)
        if (row === undefined) continue

        // cap the per-turn display text
        const [prompt, cost] = capRunes(promptPlaintext(row.prompt), MAX_RECALL_ITEM_CHARS)
        if (cost === 0) continue

        // convert SQLite BLOB to number[] for MMR
        const embedding = row.embedding
        const embeddingVec = embedding !== null && embedding.length === dim * 4
            ? Array.from({ length: dim }, (_, i) => embedding.readFloatLE(i * 4))
            : null
        
        candidates.push({ turnID, prompt, cost, embedding: embeddingVec })
    }

    return mmrSelect(candidates, embedding.length > 0 ? embedding : null) // remove redundancy, widen diversity
}

function buildMatchQuery(prompt: string): string {
    return prompt.split(/\s+/).filter(Boolean).slice(0, MAX_MATCH_TERMS)
        .map(token => '"' + token.replaceAll('"', '""') + '"').join(' OR ')
}

// RRF: sum 1/(k+rank) per leg
function rrfFuse(vecLeg: number[], kwLeg: number[]): Array<{ turnID: number; ranks: [number, number] }> {
    const fused = new Map<number, { score: number; ranks: [number, number] }>()
    for (const [legIdx, leg] of [vecLeg, kwLeg].entries()) {
        for (const [rank, turnID] of leg.entries()) {
            const entry: { score: number; ranks: [number, number] } =
                fused.get(turnID) ?? { score: 0, ranks: [UNRANKED, UNRANKED] }
            entry.score += 1 / (RRF_K + rank)
            entry.ranks[legIdx] = Math.min(entry.ranks[legIdx] ?? UNRANKED, rank)
            fused.set(turnID, entry)
        }
    }
    return [...fused.entries()]
        .sort((a, b) => (b[1].score - a[1].score) || (a[0] - b[0]))
        .map(([turnID, entry]) => ({ turnID, ranks: entry.ranks }))
}

function mmrSelect(candidates: RecallCandidate[], prompt: number[] | null): Recall[] {
    const recall: Recall[] = []
    const selected: Array<number[] | null> = []    // selected embeddings, in selection order
    let remaining = MAX_RECALL_CHARS
    const taken = new Array<boolean>(candidates.length).fill(false)

    // relevance against the current prompt is loop-invariant; compute once per candidate
    const similarity = candidates.map(candidate => ({ candidate, relevance: dotProduct(candidate.embedding, prompt) }))

    // can do selection only if current prompt can be embedded and
    // some candidates have summary embeddings
    const canSelect = prompt !== null && candidates.some(candidate => candidate.embedding !== null)

    for (;;) { // worst-case time complexity: O(N^3)
        // pick the next best candidate
	let nextBestTurn: RecallCandidate | null = null
        let nextBestIndex = -1
        let nextBestScore = -Infinity
        
        for (const [idx, { candidate, relevance }] of similarity.entries()) {
            if (taken[idx]) continue
            
            // check budget fit
            if (candidate.cost > remaining) { taken[idx] = true; continue } // skip-if-unfit
            
            // determine redundancy
            let diversity = 0
            for (const embedding of selected) {
                diversity = Math.max(diversity, dotProduct(candidate.embedding, embedding))
            }

            // compute MMR score
            const score = MMR_LAMBDA * relevance - (1 - MMR_LAMBDA) * diversity

            // make MMR selection
            if (score > nextBestScore) { nextBestTurn = candidate; nextBestIndex = idx; nextBestScore = score }
        }
        // do the MMR selection
	if (nextBestTurn === null) break
        if (canSelect && nextBestScore <= 0.0 && recall.length > 0) break
        taken[nextBestIndex] = true

        // update budget
        remaining -= nextBestTurn.cost

        // hydrate selected
        recall.push({ turnID: nextBestTurn.turnID, prompt: nextBestTurn.prompt })

        // keep the selected
        selected.push(nextBestTurn.embedding)

        // stop when we have MAX_RECALL_ITEMS
        if (recall.length >= MAX_RECALL_ITEMS) break
    }
    return recall
}

