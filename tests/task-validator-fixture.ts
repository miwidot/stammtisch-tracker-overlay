import type { TaskData } from '../src/lib/types.js';
/** Build the baseline API task fixture used by validator tests. */
export const createApiTask = (overrides: Partial<TaskData> = {}): TaskData => ({
  id: 'test-task-id',
  name: 'Test Task',
  minPlayerLevel: 10,
  wikiLink: 'https://wiki.example.com/test',
  objectives: [],
  ...overrides,
});
