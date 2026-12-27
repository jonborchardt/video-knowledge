// Public API of the audience module. Nothing imports it (`importedByNone` in tests/boundaries.json): the history and
// the report are read by people, never by the board, a stage or the site.
export { type History, historyPath, label, pull, report, reportPath } from './audience';
export { type FakeState, fakeClient } from './client';
export {
  ANALYTICS_SCOPE,
  TOKEN_KEY,
  analyticsClient,
  analyticsClients,
  analyticsCredentials,
  authorize,
} from './youtube-analytics';
