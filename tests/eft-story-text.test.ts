/**
 * Tests for the TypeScript story pipeline
 * (scripts/eft-story-wiki.ts, scripts/eft-story-generate.ts,
 * scripts/eft-story-write.ts, scripts/lib/sequence-matcher.ts)
 */

import { describe, expect, it } from './test-support.js';

import { sequenceRatio } from '../scripts/lib/sequence-matcher.js';
import { cleanObjectiveLine, parseObjectives } from '../scripts/eft-story-wiki.js';

describe('sequenceRatio (difflib SequenceMatcher.ratio port)', () => {
  // Expected values computed with CPython difflib.SequenceMatcher(None, a, b).ratio()
  const vectors: Array<[string, string, number]> = [
    ['', '', 1.0],
    ['abc', '', 0.0],
    ['abc', 'abc', 1.0],
    [
      'locate the underground laboratory entrance',
      'locate the underground lab entrance',
      0.9090909090909091,
    ],
    ['hand over # golden neck chains', 'hand over # gp coins', 0.72],
    [
      'eliminate # pmc operatives',
      'eliminate # scav raiders while wearing a vest',
      0.5915492957746479,
    ],
    // long inputs exercise the autojunk (popular element) heuristic
    ['a'.repeat(250), 'a'.repeat(100) + 'b'.repeat(150), 0.4],
    [
      'survive and extract from the labyrinth '.repeat(8),
      'survive and extract from labyrinth '.repeat(8),
      0.08445945945945946,
    ],
  ];

  it('matches CPython difflib exactly', () => {
    for (const [a, b, expected] of vectors) {
      expect(sequenceRatio(a, b)).toBeCloseTo(expected, 12);
    }
  });

  it('is 1.0 for identical non-empty strings', () => {
    expect(sequenceRatio('tarkov', 'tarkov')).toBe(1.0);
  });
});

describe('cleanObjectiveLine', () => {
  it('strips wiki links, keeping the display text', () => {
    expect(cleanObjectiveLine('* Locate the [[Terminal|terminal entrance]]')).toEqual({
      text: 'Locate the terminal entrance',
      optional: false,
    });
    expect(cleanObjectiveLine('* Reach [[Streets of Tarkov]]')).toEqual({
      text: 'Reach Streets of Tarkov',
      optional: false,
    });
  });

  it('detects and strips the (optional) marker', () => {
    const result = cleanObjectiveLine("* Kill the boss (''Optional'')");
    expect(result.optional).toBe(true);
    expect(result.text).toBe('Kill the boss');
  });

  it('removes html tags and bold/italic quotes', () => {
    expect(cleanObjectiveLine("* <font color=red>'''Survive'''</font> the raid")).toEqual({
      text: 'Survive the raid',
      optional: false,
    });
  });

  it('does not let quote stripping rebuild a tag the tag pass missed', () => {
    // `<''script` has no closing bracket, so the tag pass leaves it alone and
    // removing the italic markers would otherwise yield `<script`.
    for (const line of ["<''script", "<'''script", "<''script alert(1)", "<''img src=x"]) {
      const { text } = cleanObjectiveLine(line);
      expect(text).not.toMatch(/[<>]/);
      expect(text.toLowerCase()).not.toContain('<script');
    }
    expect(cleanObjectiveLine("<''script").text).toBe('script');
  });

  it('keeps objective wording intact when brackets are unbalanced', () => {
    expect(cleanObjectiveLine('* Survive the raid <3').text).toBe('Survive the raid 3');
  });
});

describe('parseObjectives', () => {
  const wikitext = [
    '== Description ==',
    'Some intro text',
    '== Objectives ==',
    '* First objective',
    "* Second objective (''optional'')",
    "'''If you side with them:'''",
    '* Third objective',
    '',
    '== Rewards ==',
    '* Not an objective',
  ].join('\n');

  it('parses bullet lines and treats a conditional branch as not required', () => {
    const objectives = parseObjectives(wikitext);
    expect(objectives).toEqual([
      { text: 'First objective', optional: false },
      { text: 'Second objective', optional: true },
      // Under "'''If you side with them:'''", so it applies only to players who
      // took that branch. Marking it required would block everyone else.
      { text: 'Third objective', optional: true },
    ]);
  });

  it('closes a conditional branch at an unconditional header', () => {
    const branched = [
      '== Objectives ==',
      '* Always required',
      "'''If the case was given away'''",
      '* Branch only',
      "'''Once you have the case'''",
      '* Required again',
      '=== If you accept the offer ===',
      '* Ending branch',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(branched)).toEqual([
      { text: 'Always required', optional: false },
      { text: 'Branch only', optional: true },
      // "Once you have the case" states sequence, not a choice, so it ends the
      // branch rather than extending it.
      { text: 'Required again', optional: false },
      // Heading-delimited branches count too, not just bold ones.
      { text: 'Ending branch', optional: true },
    ]);
  });

  it('ends a group of branch alternatives at a horizontal rule', () => {
    // Shaped after the real Boreas Objectives section, where each `<hr/>` closes a
    // set of "If ..." variants and the universal storyline resumes after it.
    // Treating the rule as a no-op left the last branch open and published trunk
    // objectives as optional.
    const boreasShaped = [
      '== Objectives ==',
      '* Arrange a transport to the icebreaker',
      "'''If you gave the Armored case to Prapor'''",
      '* Hand over the AMG-10 fluid to Prapor',
      "'''If you have not completed Falling Skies'''",
      '* Eliminate any 30 targets on Reserve',
      '<hr/>',
      '* Find an alternative transport to the icebreaker',
      '* Board the smuggler hovercraft',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(boreasShaped)).toEqual([
      { text: 'Arrange a transport to the icebreaker', optional: false },
      { text: 'Hand over the AMG-10 fluid to Prapor', optional: true },
      { text: 'Eliminate any 30 targets on Reserve', optional: true },
      // Post-rule trunk: required for everyone regardless of the branch taken.
      { text: 'Find an alternative transport to the icebreaker', optional: false },
      { text: 'Board the smuggler hovercraft', optional: false },
    ]);
  });

  it('does not promote a nested convergence out of its enclosing ending', () => {
    // Convergence across nested alternatives only proves the step is unavoidable
    // *within* the enclosing branch. If that branch is itself conditional, players
    // who never enter the ending never see the step.
    const nested = [
      '== Objectives ==',
      '=== If you accept the offer ===',
      "'''If you have the case'''",
      '* Step A',
      '* Common step',
      "'''If you lack the case'''",
      '* Step B',
      '* Common step',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(nested)).toEqual([
      { text: 'Step A', optional: true },
      { text: 'Common step', optional: true },
      { text: 'Step B', optional: true },
      { text: 'Common step', optional: true },
    ]);
  });

  it('detects convergence across heading-delimited alternatives too', () => {
    // The Ticket's endings are `===If ...===` sections. Closing the group between
    // them would put each ending in its own group and make convergence undetectable,
    // so a step every ending requires would be published optional.
    const endings = [
      '== Objectives ==',
      '=== If you accept the offer ===',
      '* Accept it',
      '* Arrive at the Terminal',
      '=== If you refuse the offer ===',
      '* Refuse it',
      '* Arrive at the Terminal',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(endings)).toEqual([
      { text: 'Accept it', optional: true },
      { text: 'Arrive at the Terminal', optional: false },
      { text: 'Refuse it', optional: true },
      { text: 'Arrive at the Terminal', optional: false },
    ]);
  });

  it('keeps a step required when every branch alternative repeats it', () => {
    // Boreas converges: each "If ..." variant ends on the same closing step, so no
    // choice avoids it and publishing it optional would understate the storyline.
    const converging = [
      '== Objectives ==',
      "'''If you have completed The Price of Independence'''",
      '* Return to the Hideout',
      '* Tell Mechanic that you found transport',
      "'''If you have completed Choose Your Friends Wisely'''",
      '* Hand over 200 rounds',
      '* Tell Mechanic that you found transport',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(converging)).toEqual([
      // Present in one alternative only, so genuinely branch-specific.
      { text: 'Return to the Hideout', optional: true },
      { text: 'Tell Mechanic that you found transport', optional: false },
      { text: 'Hand over 200 rounds', optional: true },
      { text: 'Tell Mechanic that you found transport', optional: false },
    ]);
  });

  it('keeps a step required when it also appears outside any branch', () => {
    const alsoTrunk = [
      '== Objectives ==',
      "'''If you took the long way'''",
      '* Return to the BTR driver',
      '<hr/>',
      '* Return to the BTR driver',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(alsoTrunk)).toEqual([
      // Stated unconditionally later, so the branch occurrence is not a choice.
      { text: 'Return to the BTR driver', optional: false },
      { text: 'Return to the BTR driver', optional: false },
    ]);
  });

  it('never overrides an explicit optional marker with branch inference', () => {
    // Boreas uses "Reach the engine room" both as an (Optional) hint under one step
    // and as a required step later. Only the inline marker separates them, so the
    // trunk inference must not promote the marked one to required.
    const markedAndTrunk = [
      '== Objectives ==',
      '* Access the engine room',
      "** (''Optional'') Reach the engine room",
      '* Reach the engine room',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(markedAndTrunk)).toEqual([
      { text: 'Access the engine room', optional: false },
      { text: 'Reach the engine room', optional: true },
      { text: 'Reach the engine room', optional: false },
    ]);
  });

  it('does not let a bold sub-header close the ending it sits inside', () => {
    // The Ticket nests bold sub-headers under `===If ...===` ending sections. A
    // sub-header closing the outer branch would leak that ending's objectives out
    // as universally required.
    const nested = [
      '== Objectives ==',
      '* Contact Mr. Kerman',
      "=== If you accept Mr. Kerman's offer ===",
      '* Accept the offer',
      "'''After the completion of Prapor's tasks'''",
      '* Hand over the case to Prapor',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(nested)).toEqual([
      { text: 'Contact Mr. Kerman', optional: false },
      { text: 'Accept the offer', optional: true },
      // Still inside the ending branch, despite the unconditional sub-header.
      { text: 'Hand over the case to Prapor', optional: true },
    ]);
  });

  it('ends a conditional heading branch at a horizontal rule', () => {
    // A rule is a branch terminator for headings the same way it is for bold
    // sub-headers: an unconditional step after it belongs to the trunk, not to
    // the alternative section that happens to contain the rule.
    const mixed = [
      '== Objectives ==',
      '=== If you accept the offer ===',
      '* Accept the offer',
      '<hr/>',
      '* Return to Mechanic',
      '== Rewards ==',
    ].join('\n');
    expect(parseObjectives(mixed)).toEqual([
      { text: 'Accept the offer', optional: true },
      { text: 'Return to Mechanic', optional: false },
    ]);
  });

  it('returns empty when no Objectives section exists', () => {
    expect(parseObjectives('== Rewards ==\n* something')).toEqual([]);
  });
});
