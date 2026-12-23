/**
 * Tests for the story-chapter data generated from the local quest reference.
 *
 * Guards the invariants of the extraction/merge pipeline (scripts/eft-story-*):
 * chapter -> source quest traceability, objective id/source integrity (every
 * chapter, including The Ticket, must use real 24-hex client ids), the required
 * Boreas chapter (issue #233), the four real endings and their coverage, the
 * pinned source capture, and that no chapter unlocks a task the overlay
 * disables.
 */

import { describe, expect, it } from './test-support.js';
import { readFileSync } from 'fs';
import { join } from 'path';
import JSON5 from 'json5';
import Ajv from 'ajv';
import {
  getProjectPaths,
  loadAllJson5FromDir,
  STORY_ENDINGS,
  type StoryChapter,
} from '../src/lib/index.js';

function loadStoryChapters(): Record<string, StoryChapter> {
  const { srcDir } = getProjectPaths();
  const additions = loadAllJson5FromDir(join(srcDir, 'additions'), false);
  return (additions.storyChapters ?? {}) as Record<string, StoryChapter>;
}

describe('story chapters (EFT-sourced)', () => {
  const chapters = loadStoryChapters();

  it('places corroborated investigations before their follow-up searches', () => {
    for (const [chapterId, earlier, later] of [
      ['tour', '68c42742aba9a345346af424', '68c427c12529fc8fe8d2ded6'],
      ['tour', '69bd84d0e08ef0a8d3a85950', '68c427c12529fc8fe8d2ded6'],
      ['they-are-already-here', '68e2f43f658e1944967717d6', '68e2f412da3da7800550bcca'],
      ['they-are-already-here', '68e3cfb56d2dff9ad6b618a4', '68bc6cda0fd9f69c1c860815'],
      ['they-are-already-here', '68e3cfb56d2dff9ad6b618a4', '68bc6cee5d6a14b608a68e4e'],
      ['the-ticket', '68f7ebabf77d9bba8fd60fae', '68f7ed640efeca1d4e693371'],
      ['the-ticket', '68f7ed640efeca1d4e693371', '68f7ed9e8ad566b5c5419f46'],
      ['the-ticket', '68f7ed640efeca1d4e693371', '68f7ef835b65e040bc7a1317'],
      ['the-ticket', '68f7ed640efeca1d4e693371', '68f7edbd3a999dffc6a47b09'],
      ['falling-skies', '68f3e4d558b556716299f8de', '68f3e55328d1ce80fa65af1e'],
      ['falling-skies', '68f3e55328d1ce80fa65af1e', '68c01c6c954650cf2b48bbea'],
      ['falling-skies', '68c01c6c954650cf2b48bbea', '68b83ecbe7204965a7265865'],
      ['falling-skies', '68c01c6c954650cf2b48bbea', '678f6eae2ed26c2110cb9909'],
      ['falling-skies', '68c01c6c954650cf2b48bbea', '678f6edd6b76b693d0f62654'],
      ['falling-skies', '68c01c6c954650cf2b48bbea', '678f6ec00199b227bbf61473'],
      ['accidental-witness', '68f10c6d450cc4e461d7d95b', '68f0ff6bb0c5f1c1e59ee772'],
      ['accidental-witness', '6907e6e7dfe4440eca8e7c4b', '68f11ad800eefa59290cede0'],
      ['accidental-witness', '6907e6e7dfe4440eca8e7c4b', '68f11af4fdaaf4ef0473e514'],
      ['the-labyrinth', '68ffe508dcb52296aa8a4006', '68e4e8b45fae2c907a1c4343'],
      ['the-labyrinth', '68ffe508dcb52296aa8a4006', '68e4e97ed2c83e861e65119c'],
    ]) {
      const ids = (chapters[chapterId]!.objectives ?? []).map((objective) => objective.id);
      expect(ids).toContain(earlier);
      expect(ids).toContain(later);
      expect(ids.indexOf(earlier)).toBeLessThan(ids.indexOf(later));
    }
  });

  it.each([
    ['68b5758c09b1506a5cd4e3a3', 'main', '2,000 USD'],
    ['678fa1b62f3482f90842ff2f', 'main', '2,000 USD to Therapist'],
    ['68b95c8cf26f696276119422', 'main', '2 Toolsets in raid'],
    ['678fa38cc5377951addd369f', 'main', '2 Toolsets found in raid'],
    ['68b95cad7b5e2749d0f9bd46', 'main', '5 Printed circuit boards in raid'],
    ['678fa3a6a65842dba9d420f8', 'main', '5 Printed circuit boards found in raid'],
    ['68b95cca591ec8a847687a27', 'main', '3 Rechargeable batteries in raid'],
    ['678fa3bd675748f2b6d98c7e', 'main', '3 Rechargeable batteries found in raid'],
    ['68d9bb9ad5c5839176775f2a', 'main', '4 PMC operatives without dying'],
    ['68d9bbce89faeea65cedb507', 'main', '15 targets without dying'],
    ['68feac1954fb4abc26e3cc22', 'main', '5,000,000 RUB'],
    ['68ec69e3234c86444b09d2f2', 'main', '5,000,000 RUB to Mechanic'],
    ['67bc79d9d5807d6fa5b18466', 'optional', '3 TerraGroup "Blue Folders" materials'],
    ['67bc79ed0e70fe1ee20ca3eb', 'optional', '3 TerraGroup "Blue Folders" materials'],
    ['67bc7afbff2e9e386993ea66', 'optional', '15 targets in one raid on Interchange'],
    ['68e6aa67ad4bcfc1a03333c9', 'optional', '40 Physical Bitcoins'],
    ['67bc9f527b52304e9e27ee5a', 'optional', '40 Physical Bitcoins to Mechanic'],
    ['69247e3953de0941eff6df58', 'optional', '5 PMC operatives in one raid on Interchange'],
    ['6924820dbf8cf5498b05dac2', 'optional', '5 PMC operatives in one raid on Shoreline'],
    ['69b2d6f684c22c8abf711981', 'optional', "10 targets at the smugglers' territories"],
    // The quest counter tracks 2,500 EUR even though the helicopter fare is 2,400 EUR.
    ['69e787cf1a8e0d067c803580', 'optional', '2,500 EUR'],
    ['69e788a5aa6ebbdbf9fad1ef', 'optional', '2,500 EUR'],
    ['69e78b1409ffeb5a0cbffff3', 'optional', '2,500 EUR'],
    ['69bc1365df7ea56ae5b7ec73', 'main', '3 Ultralink satellite communication modules in raid'],
    [
      '69bc1373ceb4678a2e393625',
      'main',
      '3 Ultralink satellite communication modules found in raid',
    ],
    ['69c15a0fb61d78c89b5fe307', 'optional', '5 respirators'],
    ['69c159ad1ba493f9f60a66fb', 'main', '5 respirators'],
    ['69c15642d2d74180f90e78bb', 'main', '20 targets on the icebreaker'],
    ['69c159ef9fa4c0e8f7d74a8e', 'optional', '2 class 5+ ballistic plates'],
    ['69c158cd9e33113cb865839b', 'main', '2 class 5+ ballistic plates'],
  ])('shows the quantity and preserves progress type for %s', (id, type, quantity) => {
    const objective = Object.values(chapters)
      .flatMap((chapter) => chapter.objectives ?? [])
      .find((entry) => entry.id === id);
    expect(objective?.type).toBe(type);
    expect(objective?.description).toContain(` ${quantity}`);
  });

  it('includes the Boreas chapter with real objectives (issue #233)', () => {
    const boreas = chapters.boreas;
    expect(boreas).toBeDefined();
    expect(boreas.chapterQuestId).toBe('69d38381cea4b428690ea1d9');
    expect((boreas.objectives ?? []).length).toBeGreaterThan(20);
    // The AMG-10 hand-in that Oil Change (#233) depends on is part of this chapter.
    const texts = (boreas.objectives ?? []).map((o) => o.description.toLowerCase());
    expect(texts.some((t) => t.includes('amg-10'))).toBe(true);
  });

  it('maps every chapter to its source story quest id', () => {
    const entries = Object.values(chapters);
    expect(entries.length).toBeGreaterThanOrEqual(10);
    for (const ch of entries) {
      expect(ch.chapterQuestId, `${ch.id} chapterQuestId`).toMatch(/^[0-9a-f]{24}$/);
    }
  });

  it('keeps EFT-sourced objectives traceable and globally uniquely keyed', () => {
    const seen = new Map<string, string>();
    for (const [cid, ch] of Object.entries(chapters)) {
      for (const obj of ch.objectives ?? []) {
        expect(
          seen.has(obj.id),
          `duplicate objective id ${obj.id} (${seen.get(obj.id)} & ${cid})`
        ).toBe(false);
        seen.set(obj.id, cid);
        expect(['main', 'optional']).toContain(obj.type);
        // Every chapter is generated straight from the quest reference, where the
        // objective id IS the stable source objective id (24-hex) plus a
        // sourceQuestId linking it to its sub-quest. No chapter is exempt: a
        // fabricated id cannot be aligned to game data by a consumer, so The
        // Ticket's former `the-ticket-main-n` ids are not allowed back in.
        expect(obj.id, `${cid} objective id`).toMatch(/^[0-9a-f]{24}$/);
        expect(obj.sourceQuestId, `${cid}/${obj.id} sourceQuestId`).toMatch(/^[0-9a-f]{24}$/);
      }
    }
  });

  it('ties The Ticket endings to real client ending ids', () => {
    // Slugs (savior/fallen/survivor/debtor) are gone - they could not be aligned
    // to anything a consumer stores.
    const REAL_ENDING_IDS = new Set(STORY_ENDINGS.map((ending) => ending.id));
    const ticket = chapters['the-ticket'];
    expect(ticket).toBeDefined();
    const tagged = (ticket.objectives ?? []).filter((o) => o.endingId);
    expect(tagged.length).toBeGreaterThan(0);
    for (const objective of tagged) {
      expect(REAL_ENDING_IDS, `${objective.id} endingId`).toContain(objective.endingId);
    }
  });

  it('models every client ending on The Ticket, with real ids and honest coverage', () => {
    // The four endings come from `client/ending_list`; each is gated by one of
    // The Ticket's sub-quests. The whole branch set is restated at chapter level
    // so the chapter cannot claim four endings in prose while modelling one, and
    // an ending the capture could not resolve reports 0 objectives instead of
    // vanishing (which is how three of them were silently dropped before).
    const ticket = chapters['the-ticket'];
    expect(ticket).toBeDefined();
    const endings = ticket.endings ?? [];
    expect(endings.length).toBe(STORY_ENDINGS.length);
    for (const ending of STORY_ENDINGS) {
      const modelled = endings.find((candidate) => candidate.id === ending.id);
      expect(modelled, `ending ${ending.systemName} missing`).toBeDefined();
      expect(modelled!.systemName).toBe(ending.systemName);
      expect(modelled!.gateQuestId).toBe(ending.gateQuestId);
      // Objectives can only be attributed when the gate sub-quest resolved, and
      // a resolved gate that contributes objectives must report them.
      expect(modelled!.resolvedInReference).toBe(modelled!.objectiveCount > 0);
    }
    // Exactly one branch has objective-level evidence in the pinned capture; if a
    // future capture resolves more gates this must be revisited deliberately
    // rather than drift.
    expect(endings.filter((ending) => ending.objectiveCount > 0).length).toBe(1);
    expect(endings.find((ending) => ending.objectiveCount > 0)?.systemName).toBe(
      'EscapedFromTarkovForHumanity'
    );
  });

  it('ties every tagged objective to an ending its chapter declares', () => {
    for (const [cid, ch] of Object.entries(chapters)) {
      const declared = new Map((ch.endings ?? []).map((ending) => [ending.id, ending]));
      const tallies = new Map<string, number>();
      for (const objective of ch.objectives ?? []) {
        if (!objective.endingId) continue;
        const ending = declared.get(objective.endingId);
        expect(ending, `${cid}/${objective.id} endingId not declared by chapter`).toBeDefined();
        // The objective must belong to that ending's gate sub-quest - the only
        // evidence that links the two.
        expect(objective.sourceQuestId, `${cid}/${objective.id} sourceQuestId`).toBe(
          ending!.gateQuestId
        );
        tallies.set(objective.endingId, (tallies.get(objective.endingId) ?? 0) + 1);
      }
      for (const ending of ch.endings ?? []) {
        expect(ending.objectiveCount, `${cid} ${ending.systemName} objectiveCount`).toBe(
          tallies.get(ending.id) ?? 0
        );
      }
    }
  });

  it('reports reference coverage on every chapter', () => {
    // Coverage is the guard against reading a chapter as complete: the client
    // only returns a story sub-quest template once the player has reached it.
    for (const [cid, ch] of Object.entries(chapters)) {
      const coverage = ch.referenceCoverage;
      expect(coverage, `${cid} referenceCoverage`).toBeDefined();
      expect(coverage!.referencedSubquests).toBeGreaterThan(0);
      expect(coverage!.resolvedSubquests).toBeGreaterThan(0);
      expect(coverage!.resolvedSubquests).toBeLessThanOrEqual(coverage!.referencedSubquests);
      expect(coverage!.partial).toBe(
        coverage!.resolvedSubquests < coverage!.referencedSubquests ||
          (coverage!.missingObjectiveTexts ?? 0) > 0
      );
      const sources = new Set((ch.objectives ?? []).map((objective) => objective.sourceQuestId));
      expect(sources.size, `${cid} distinct sourceQuestIds`).toBeLessThanOrEqual(
        coverage!.resolvedSubquests
      );
    }
    // The Ticket's coverage is partial today (35 of 88 sub-quests); asserting it
    // keeps the fact machine-checked rather than prose.
    expect(chapters['the-ticket'].referenceCoverage?.partial).toBe(true);
    // The Labyrinth's 5 sub-quests are all resolved; its hidden XP gate must
    // not count as missing objective text.
    expect(chapters['the-labyrinth'].referenceCoverage?.partial).toBe(false);
    expect(chapters['the-labyrinth'].referenceCoverage?.missingObjectiveTexts).toBeUndefined();
  });

  it('keeps the schema ending enums in sync with STORY_ENDINGS', () => {
    // The schema hardcodes the ending ids on purpose (it is what stops slugs
    // coming back), which only stays correct while it matches the exported
    // registry consumers compile against.
    const { schemasDir } = getProjectPaths();
    const schema = JSON5.parse(
      readFileSync(join(schemasDir, 'story-chapter.schema.json'), 'utf8')
    ) as any;
    const chapterSchema = schema.additionalProperties.properties;
    const expected = STORY_ENDINGS.map((ending) => ending.id);
    expect(chapterSchema.endings.items.properties.id.enum.slice().sort()).toEqual(
      expected.slice().sort()
    );
    expect(chapterSchema.objectives.items.properties.endingId.enum.slice().sort()).toEqual(
      expected.slice().sort()
    );
  });

  it('rejects reference coverage that omits objective text yet claims completeness', () => {
    // `missingObjectiveTexts > 0` with `partial: false` is contradictory: a
    // consumer reading it would treat an incomplete chapter as complete. The
    // generator never emits that pair, but eft-story-write.ts validates against
    // this schema, so the schema is what stops it entering the artifact.
    const { schemasDir } = getProjectPaths();
    const schema = JSON5.parse(
      readFileSync(join(schemasDir, 'story-chapter.schema.json'), 'utf8')
    ) as object;
    const ajv = new Ajv({ allErrors: true, strict: false, strictTypes: true });
    const validate = ajv.compile(schema);

    const chapter = (coverage: Record<string, unknown>) => ({
      'blue-fire': {
        id: 'blue-fire',
        name: 'Blue Fire',
        normalizedName: 'blue-fire',
        wikiLink: 'https://escapefromtarkov.fandom.com/wiki/Blue_Fire',
        order: 1,
        chapterQuestId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        objectives: [],
        referenceCoverage: coverage,
        autoStart: false,
        chapterRequirements: [],
      },
    });

    expect(
      validate(chapter({ referencedSubquests: 10, resolvedSubquests: 8, partial: true })),
      'valid coverage rejected'
    ).toBe(true);
    expect(
      validate(
        chapter({
          referencedSubquests: 10,
          resolvedSubquests: 8,
          missingObjectiveTexts: 2,
          partial: false,
        })
      ),
      'contradictory coverage accepted'
    ).toBe(false);
    // Zero missing text with full resolution may legitimately be complete.
    expect(
      validate(chapter({ referencedSubquests: 5, resolvedSubquests: 5, partial: false })),
      'complete coverage rejected'
    ).toBe(true);
  });

  it('keeps the objective the prestige overrides depend on', () => {
    // src/overrides/modes/*/prestige.json5 point storyObjectiveStatus at this
    // real objective id; regeneration must not drop or renumber it.
    const ticket = chapters['the-ticket'];
    const anchor = (ticket.objectives ?? []).find((o) => o.id === '68e2ecfeb88d405a420774f8');
    expect(anchor, 'prestige anchor objective missing').toBeDefined();
    expect(anchor!.description).toBe('Obtain the "Ticket"');
  });

  it('pins the source capture that produced the committed chapters', () => {
    // Generation is local-only (data/reference/ is gitignored), so the lock is the only
    // thing that makes the committed output auditable: it records which capture
    // was used, not any of its field values.
    const lock = JSON.parse(readFileSync(join('scripts', 'story-reference.lock.json'), 'utf8')) as {
      file: string;
      sha256: string;
      bytes: number;
      clientVersion: string | null;
      gameMode: string | null;
      capturedAt: string | null;
      quests: number;
      chapterQuests: number;
      objectiveTexts: number;
      supplementalReferences?: Array<{ file: string; sha256: string; quests: number }>;
      combinedCoverage?: { quests: number; chapterQuests: number; objectiveTexts: number };
    };
    expect(lock.file).toMatch(/^data\/reference\/.+\.json$/);
    expect(lock.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.bytes).toBeGreaterThan(0);
    expect(lock.quests).toBeGreaterThan(0);
    // Provenance a reviewer needs to judge the source: which client build, which
    // mode, and when. A lock that cannot answer those is not auditable.
    expect(lock.clientVersion, 'lock clientVersion').toMatch(/\d+\.\d+\.\d+/);
    expect(['regular', 'pve', 'pvp-season']).toContain(lock.gameMode);
    expect(Number.isNaN(Date.parse(lock.capturedAt ?? '')), 'lock capturedAt').toBe(false);
    const coverage = lock.combinedCoverage ?? lock;
    expect(coverage.chapterQuests).toBe(Object.keys(chapters).length);
    expect(lock.supplementalReferences, 'committed supplemental source pins').toHaveLength(2);
    expect(lock.combinedCoverage, 'combined source coverage').toBeDefined();
    for (const supplement of lock.supplementalReferences ?? []) {
      expect(supplement.file).toMatch(/^data\/reference\/.+\.json$/);
      expect(supplement.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(supplement.quests).toBeGreaterThan(0);
    }
    // Every objective comes from the hash-locked reference union.
    const objectives = Object.values(chapters).reduce(
      (total, ch) => total + (ch.objectives ?? []).length,
      0
    );
    expect(coverage.objectiveTexts).toBe(objectives);
    // Sub-quest coverage has to add up to the capture too, so a hand-edited lock
    // or hand-edited chapters disagree.
    const resolved = Object.values(chapters).reduce(
      (total, ch) => total + (ch.referenceCoverage?.resolvedSubquests ?? 0),
      0
    );
    expect(resolved).toBeLessThanOrEqual(coverage.quests);
  });

  it('keeps canonical chapter-local quest completion exclusions', () => {
    let count = 0;
    for (const [cid, chapter] of Object.entries(chapters)) {
      const sources = new Set(chapter.objectives?.map((objective) => objective.sourceQuestId));
      const pairs = chapter.mutuallyExclusiveQuestPairs ?? [];
      const seen = new Set<string>();
      for (const [left, right] of pairs) {
        expect(left, cid).toMatch(/^[0-9a-f]{24}$/);
        expect(right, cid).toMatch(/^[0-9a-f]{24}$/);
        expect(left < right, `${cid}: pair must be sorted and distinct`).toBe(true);
        expect(sources, cid).toContain(left);
        expect(sources, cid).toContain(right);
        expect(seen.has(`${left}:${right}`), `${cid}: duplicate pair`).toBe(false);
        seen.add(`${left}:${right}`);
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(0);
    expect(chapters['the-ticket'].mutuallyExclusiveQuestPairs).toContainEqual([
      '67bc9d70adb794ecb40f5755',
      '67bc9e3e7801bf5c41017b82',
    ]);
  });

  it('allows retrieving the armored case before choosing to keep it', () => {
    const chapter = chapters['falling-skies'];
    const retrieve = chapter.objectives?.find((o) => o.id === '679cdee4ce3a208fee0ad65a');
    const keep = chapter.objectives?.find((o) => o.id === '690177dcaaed5ef80cdcd1ef');
    expect(retrieve?.description).toBe('Retrieve the armored case');
    expect(keep?.description).toBe('Keep the armored case for yourself');
    expect(chapter.mutuallyExclusiveQuestPairs).toContainEqual([
      '679cdee4ce3a208fee0ad657',
      '68cd7d6d9510d63fdb05a76a',
    ]);
    expect(retrieve?.mutuallyExclusiveWith ?? []).not.toContain(keep!.id);
    expect(keep?.mutuallyExclusiveWith ?? []).not.toContain(retrieve!.id);
    // No quest-completion exclusion is promoted into an objective constraint.
    for (const chapter of Object.values(chapters)) {
      for (const objective of chapter.objectives ?? []) {
        expect(objective.mutuallyExclusiveWith).toBeUndefined();
      }
    }
  });

  it('never points a chapter unlock at a task the overlay disables', () => {
    // A story chapter claiming to unlock a retired quest is dead information;
    // the pre-1.1 Lightkeeper access chain was removed this way.
    const { srcDir } = getProjectPaths();
    const overrides = loadAllJson5FromDir(join(srcDir, 'overrides'), false);
    const baseTasks = (overrides.tasks ?? {}) as Record<string, { disabled?: boolean }>;
    const disabled = new Set(
      Object.entries(baseTasks)
        .filter(([, task]) => task?.disabled === true)
        .map(([id]) => id)
    );
    expect(disabled.size).toBeGreaterThan(0);
    for (const [cid, ch] of Object.entries(chapters)) {
      for (const unlock of ch.questUnlocks ?? []) {
        expect(disabled.has(unlock.id), `${cid} unlocks disabled task ${unlock.id}`).toBe(false);
      }
    }
  });

  it.each(['\n', '\r\n'])(
    'keeps the documented authoring sample valid with %j line endings',
    (eol) => {
      // docs/MASTER_SAMPLES.md advertises a copy-paste story chapter. Tightening
      // the schema without updating it hands contributors an example that fails
      // `npm run validate`, which is how it silently went stale before.
      const { rootDir, schemasDir } = getProjectPaths();
      const md = readFileSync(join(rootDir, 'docs', 'MASTER_SAMPLES.md'), 'utf8').replace(
        /\r?\n/g,
        eol
      );
      const heading = md.indexOf('### Story Chapter (map-ready objective fields)');
      expect(heading, 'story chapter sample section missing').toBeGreaterThan(-1);
      const block = /```json5\r?\n([\s\S]*?)\r?\n```/.exec(md.slice(heading));
      expect(block, 'story chapter sample code block missing').not.toBeNull();

      const sample = JSON5.parse(block![1]);
      const schema = JSON.parse(
        readFileSync(join(schemasDir, 'story-chapter.schema.json'), 'utf8')
      );
      const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
      const valid = validate(sample);
      expect(
        valid,
        `docs sample violates story-chapter.schema.json: ${(validate.errors ?? [])
          .map((error) => `${error.instancePath} ${error.message}`)
          .join('; ')}`
      ).toBe(true);
    }
  );

  it('points every task storyObjective gate at a real chapter objective', () => {
    // Task overrides gate on story objectives by id (e.g. the Tour "Talk to
    // <trader>" steps); regeneration must not drop or renumber them.
    const { srcDir } = getProjectPaths();
    const overrides = JSON5.parse(
      readFileSync(join(srcDir, 'overrides', 'tasks.json5'), 'utf8')
    ) as Record<string, { otherRequirements?: Array<Record<string, any>> }>;
    const gates = Object.entries(overrides).flatMap(([taskId, task]) =>
      (task.otherRequirements ?? [])
        .filter((gate) => gate.type === 'storyObjective')
        .map((gate) => ({ taskId, gate }))
    );
    expect(gates.length).toBeGreaterThanOrEqual(12);
    for (const { taskId, gate } of gates) {
      const chapter = chapters[gate.storyChapter.id];
      expect(chapter?.name, `${taskId}: chapter ${gate.storyChapter.id}`).toBe(
        gate.storyChapter.name
      );
      const objective = (chapter.objectives ?? []).find((o) => o.id === gate.objective.id);
      expect(objective?.description, `${taskId}: objective ${gate.objective.id}`).toBe(
        gate.objective.name
      );
    }
  });
});
