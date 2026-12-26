import { cleanObjectiveLine, parseObjectives } from '../scripts/eft-story-wiki.js';
import { describe, expect, it } from './test-support.js';

describe('cleanObjectiveLine', () => {
  it('removes inline markers and formatting while keeping link labels and plain targets', () => {
    expect(
      cleanObjectiveLine(
        "**: '''Give''' (''Optional'') [[Armored case|''the case'']] to [[Prapor]]"
      )
    ).toEqual({ text: 'Give the case to Prapor', optional: true });
    expect(cleanObjectiveLine("* (''OPTIONAL'') Check the case")).toEqual({
      text: 'Check the case',
      optional: true,
    });
  });

  it('strips stray brackets after expanding links and removing emphasis', () => {
    expect(cleanObjectiveLine("* <b>Read</b> [[note|<''script]]")).toEqual({
      text: 'Read script',
      optional: false,
    });
    expect(cleanObjectiveLine("* ''Exit'' > now").text).toBe('Exit now');
  });
});

describe('parseObjectives branch interactions', () => {
  it('counts distinct heading alternatives with bullets, ignoring empty ones and repeated steps', () => {
    const wiki = [
      '== Objectives ==',
      '===If you accept===',
      '* Find the case',
      '* Find the case',
      '* Reach [[Terminal]]',
      '===If you wait===',
      "* (''Optional'')",
      '===Only if you refuse===',
      '* Reach terminal',
    ].join('\n');
    expect(parseObjectives(wiki)).toEqual([
      { text: 'Find the case', optional: true },
      { text: 'Find the case', optional: true },
      { text: 'Reach Terminal', optional: false },
      { text: 'Reach terminal', optional: false },
    ]);
  });

  it('limits convergence to each group and preserves a marked occurrence of a common step', () => {
    const wiki = [
      '== Objectives ==',
      "'''If you arrived by boat'''",
      "* Report in (''Optional'')",
      "'''If you arrived by road'''",
      '* Report in',
      '<hr/>',
      '* Rest',
      "'''If you leave by road'''",
      '* Report in',
      "'''If you leave by boat'''",
      '* Board the boat',
    ].join('\n');
    expect(parseObjectives(wiki)).toEqual([
      { text: 'Report in', optional: true },
      { text: 'Report in', optional: false },
      { text: 'Rest', optional: false },
      { text: 'Report in', optional: true },
      { text: 'Board the boat', optional: true },
    ]);
  });

  it('keeps nested convergence inside its ending until a rule closes both levels', () => {
    const wiki = [
      '== Objectives ==',
      '===If you accept===',
      "'''If you have a key'''",
      '* Enter the office',
      "'''If you lack a key'''",
      '<!-- directions -->',
      '* Enter the office',
      '<hr/>',
      '* Leave the building',
    ].join('\n');
    expect(parseObjectives(wiki)).toEqual([
      { text: 'Enter the office', optional: true },
      { text: 'Enter the office', optional: true },
      { text: 'Leave the building', optional: false },
    ]);
  });

  it('applies a later trunk requirement to unmarked branch steps only', () => {
    const wiki = [
      '== Objectives ==',
      '===If you accept===',
      '* Talk to [[Mechanic]]',
      "** (''Optional'') Talk to Mechanic",
      '* Check the radio',
      '===After the meeting===',
      '* Talk to mechanic',
      "* Check the radio (''Optional'')",
    ].join('\n');
    expect(parseObjectives(wiki)).toEqual([
      { text: 'Talk to Mechanic', optional: false },
      { text: 'Talk to Mechanic', optional: true },
      { text: 'Check the radio', optional: true },
      { text: 'Talk to mechanic', optional: false },
      { text: 'Check the radio', optional: true },
    ]);
  });
});
