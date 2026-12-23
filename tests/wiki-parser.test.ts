import { afterEach, describe, expect, it, vi } from './test-support.js';
import { bold, colorize, dim } from '../src/lib/index.js';
import {
  extractCount,
  parseTraderLoyalty,
  parseWikiTask,
  printWikiData,
} from '../scripts/wiki-compare/wiki.js';

const aliases = new Map([
  ['woods', 'Woods'],
  ['factory', 'Factory'],
  ['customs', 'Customs'],
]);

describe('trader loyalty', () => {
  const traders = ['Skier', 'Prapor', 'BTR Driver'];

  it('groups multiple traders after a tier and keeps their mention order', () => {
    expect(
      parseTraderLoyalty(
        ['Loyalty Level IV with [[BTR Driver|BTR-Driver]] and PRAPOR, level I loyalty with Skier'],
        traders
      )
    ).toEqual([
      { trader: 'BTR Driver', level: 4 },
      { trader: 'Prapor', level: 4 },
      { trader: 'Skier', level: 1 },
    ]);
  });

  it('groups traders before tiers and assigns a trailing name to the last tier', () => {
    expect(
      parseTraderLoyalty(
        ['Prapor and Skier at Loyalty Level III, Skier at Loyalty Level 2 with BTR Driver'],
        traders
      )
    ).toEqual([
      { trader: 'Prapor', level: 3 },
      { trader: 'Skier', level: 3 },
      { trader: 'Skier', level: 2 },
      { trader: 'BTR Driver', level: 2 },
    ]);
  });

  it('pairs equal counts by position even when the wording switches mid-line', () => {
    expect(
      parseTraderLoyalty(['Loyalty Level 1 with Skier and Prapor at Loyalty Level II'], traders)
    ).toEqual([
      { trader: 'Skier', level: 1 },
      { trader: 'Prapor', level: 2 },
    ]);
  });

  it('keeps the first attribution for each valid trader and tier', () => {
    expect(
      parseTraderLoyalty(
        [
          'Loyalty Level 0 with Prapor and Loyalty Level 5 with Skier',
          'Loyalty Level II to start',
          'Loyalty Level 2 with Prapor',
          'Loyalty Level III with Prapor',
        ],
        traders,
        'PRAPOR'
      )
    ).toEqual([
      { trader: 'Prapor', level: 2, inferredTrader: true },
      { trader: 'Prapor', level: 3 },
    ]);
    expect(parseTraderLoyalty(['Loyalty Level II'], traders, 'Unknown')).toEqual([]);
  });
});

describe('linked names in objective counts', () => {
  it('removes the union of overlapping names, including repeated matches', () => {
    expect(extractCount('Find Kit 12 34 Kit 12 34 5', [' kit 12 ', '12 34', 'KIT 12'])).toBe(5);
  });

  it('finds a suffix even when a longer name only partially matches', () => {
    expect(extractCount('Find Case 7 3', ['Case 7 Deluxe', '7'])).toBe(3);
  });

  it('treats punctuation literally and bounds the normalized pattern length', () => {
    expect(extractCount('Find [[A+B (42)]] 6', ['A+B (42)'])).toBe(6);
    expect(extractCount('Find 3', ['a'.repeat(256)])).toBe(3);
    // Lowercasing U+0130 expands each character to two code units.
    expect(extractCount('Find 3', ['İ'.repeat(129)])).toBeUndefined();
  });
});

describe('wiki task sections', () => {
  it('uses the last XP and first rouble amount, retaining all raw lines including unlocks', () => {
    const task = parseWikiTask(
      'Rewards',
      `== Rewards ==
* +500 EXP
* +12,345 EXP
* [[Prapor]] Rep +0.02
* Skier Rep 0.01
* 20,000 [[Roubles]]
** 23,000 Roubles with Intelligence Center
* 2x [[First aid kit|Medkit]]
# 3 × [[Bandage]]
* Unlocks purchase of [[Ammo]] at [[Skier]]
== Guide ==
* 4x ignored`,
      aliases
    );

    expect(task.rewards).toEqual({
      xp: 12345,
      reputations: [
        { trader: 'Prapor', value: 0.02 },
        { trader: 'Skier', value: 0.01 },
      ],
      money: 20000,
      items: [
        { count: 2, name: 'Medkit' },
        { count: 3, name: 'Bandage' },
      ],
      raw: [
        '+500 EXP',
        '+12,345 EXP',
        'Prapor Rep +0.02',
        'Skier Rep 0.01',
        '20,000 Roubles',
        '23,000 Roubles with Intelligence Center',
        '2x Medkit',
        '3 × Bandage',
        'Unlocks purchase of Ammo at Skier',
      ],
    });
  });

  it('classifies a line once, allowing item matches after the base payout', () => {
    const { rewards } = parseWikiTask(
      'Mixed',
      `== Rewards ==
* 1x 500 EXP
* 2x Prapor Rep +0.01
* 3x 100 Roubles
* 4x 200 Roubles`,
      aliases
    );
    expect(rewards.items).toEqual([{ count: 4, name: '200 Roubles' }]);
  });

  it('reads link targets, deduplicates next tasks in field order and falls back to unlinked maps', () => {
    const task = parseWikiTask(
      'Route',
      `|given_by = [[Prapor|Quest giver]]
|previous = [[Start|Before]]
|next quest = [[End]]
|next = [[Middle|After]]
|next_task = [[Middle]] and [[Branch]]
|location = [[Woods|Forest]] and Factory except [[Customs]]
|maps = Factory except Customs
|locations = [[Woods]]
== Requirements ==
* Loyalty Level II
== Objectives ==
* Find 3 [[Bandage|bandages]] on [[Factory]]
* Note: In PvE mode find 2`,
      aliases
    );
    expect(task.previousTasks).toEqual(['Start']);
    expect(task.nextTasks).toEqual(['Middle', 'Branch', 'End']);
    expect(task.maps).toEqual(['Woods', 'Factory']);
    expect(task.traderLoyalty).toEqual([{ trader: 'Prapor', level: 2, inferredTrader: true }]);
    expect(task.objectives).toEqual([
      {
        text: 'Find 3 bandages on Factory',
        count: 3,
        pveCount: 2,
        maps: ['Factory'],
        items: ['bandages'],
        links: ['Bandage', 'Factory'],
      },
    ]);
  });

  it('separates required and handover rows and stops at the end of the table', () => {
    const task = parseWikiTask(
      'Supplies',
      `== Related Quest Items ==
|-
| icon || [[Key|Label]] || 1 || Required
|-
| icon || Bandage || 2 || Handover
|}
| icon || Other || 3 || Required
|}`,
      aliases
    );
    expect(task.relatedItems).toEqual([
      { name: 'Key', requirement: 'Required' },
      { name: 'Bandage', requirement: 'Handover' },
    ]);
    expect(task.relatedRequiredItems).toEqual(['Key']);
    expect(task.relatedHandoverItems).toEqual(['Bandage']);
  });

  it('preserves empty collections and undefined fields for missing sections', () => {
    expect(parseWikiTask('Empty', '|previous =\n|other = [[Unrelated]]', aliases)).toStrictEqual({
      pageTitle: 'Empty',
      requirements: [],
      objectives: [],
      rewards: { xp: undefined, reputations: [], money: undefined, items: [], raw: [] },
      minPlayerLevel: undefined,
      traderLoyalty: [],
      factionName: undefined,
      scavKarma: undefined,
      previousTasks: [],
      nextTasks: [],
      maps: [],
      relatedItems: [],
      relatedRequiredItems: [],
      relatedHandoverItems: [],
      lastRevision: undefined,
    });
  });
});

describe('wiki extraction output', () => {
  afterEach(() => vi.restoreAllMocks());

  const header = [
    '='.repeat(80),
    bold('WIKI EXTRACTION'),
    '='.repeat(80),
    '',
    `${bold('Page')}: Task`,
  ];

  function output(wikitext: string, timestamp?: string) {
    const revision = timestamp ? { timestamp, user: 'Editor', comment: '' } : undefined;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    printWikiData(parseWikiTask('Task', wikitext, aliases, revision));
    return log.mock.calls.map((args) => args.join(' '));
  }

  it('prints empty sections with their separators and omits absent details', () => {
    expect(output('')).toEqual([
      ...header,
      `${bold('Requirements')}: 0`,
      '',
      `${bold('Objectives')}: 0`,
      '',
      `${bold('Rewards')}: 0`,
      '',
      '',
    ]);
  });

  it('prints gates, inferred traders, counts, raw rewards and task links in order', () => {
    const lines = output(`|given by = [[Prapor]]
|location = [[Woods]]
|previous = [[Before]]
|next = [[After]]
== Requirements ==
* Must be level 15
* Loyalty Level 3
* Loyalty Level 2 with [[Skier]]
* Only obtainable by [[BEAR]]
* Scav karma of -6
== Objectives ==
* Find 2 keys
* Escape
== Rewards ==
* 3x [[Bandage]]`);
    expect(lines).toEqual([
      ...header,
      `${bold('Requirements')}: 5`,
      '  - Must be level 15',
      '  - Loyalty Level 3',
      '  - Loyalty Level 2 with Skier',
      '  - Only obtainable by BEAR',
      '  - Scav karma of -6',
      `  ${dim('Detected level requirement: 15')}`,
      `  ${dim('Detected trader loyalty: Prapor LL3 (trader inferred), Skier LL2')}`,
      `  ${dim('Detected faction restriction: BEAR')}`,
      `  ${dim('Detected Scav karma requirement: (direction unspecified) -6')}`,
      `  ${dim('Detected map(s): Woods')}`,
      '',
      `${bold('Objectives')}: 2`,
      '  - Find 2 keys (count: 2)',
      '  - Escape',
      '',
      `${bold('Rewards')}: 1`,
      '  - 3x Bandage',
      `  ${dim('Parsed 1 reward item(s)')}`,
      '',
      `${bold('Previous Tasks')}: Before`,
      `${bold('Next Tasks')}: After`,
      '',
    ]);
  });

  it.each([
    ['2025-11-14T23:59:59Z', colorize('[PRE-1.0]', 'red')],
    ['2025-11-15T00:00:00Z', colorize('[POST-1.0]', 'green')],
  ])('marks the revision at %s relative to launch', (timestamp, freshness) => {
    const date = new Date(timestamp);
    vi.spyOn(Date, 'now').mockReturnValue(date.getTime() + 2.5 * 86_400_000);
    const label = date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    expect(output('', timestamp).slice(header.length, header.length + 2)).toEqual([
      `${bold('Last Edit')}: ${label} (2 days ago) ${freshness}`,
      `  ${dim('by Editor')}`,
    ]);
  });
});
