// Public API of the audience module. Nothing imports it (`importedByNone` in tests/boundaries.json): the history and
// the report are read by people, never by the board, a stage or the site.
export {
  type History,
  type HistoryEntry,
  historyPath,
  label,
  loadHistory,
  pull,
  renderSection,
  report,
  reportPath,
} from './audience';
export {
  type AnalyticsClient,
  AnalyticsError,
  type CurvePoint,
  type DateRange,
  type Metrics,
  METRICS,
  type FakeState,
  fakeClient,
} from './client';
