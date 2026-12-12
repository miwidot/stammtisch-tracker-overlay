/**
 * A capture `loadReference` accepts, used by the staging-race tests below. Only
 * its shape matters: those tests exercise the staging path, not the quest data.
 */
export function makeStoryCapture(): string {
  return JSON.stringify({
    request: {
      timestamp: '2026-06-30T12:00:00Z',
      url: 'https://gw-pve.example/client/quest_list',
      headers: { 'App-Version': 'test-client' },
    },
    response: {
      body_response: {
        data: [
          {
            _id: '68cbd33676fe74b1e80bfd91',
            conditions: {
              AvailableForFinish: [{ conditionType: 'Quest', target: 'aaaaaaaaaaaaaaaaaaaaaaaa' }],
            },
          },
          {
            _id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
            conditions: { AvailableForFinish: [{ id: 'bbbbbbbbbbbbbbbbbbbbbbbb' }] },
            localization: { en: { bbbbbbbbbbbbbbbbbbbbbbbb: 'Visit the location' } },
          },
        ],
      },
    },
  });
}
