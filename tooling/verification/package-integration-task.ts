// The app config discovers all persisted suites. Limit the run to this package's directory.
export const packageIntegrationTask = (appRoot: string) => ({
  command: `vp test --root ${appRoot} --config vitest.integration.config.ts "$PWD/"`,
  cache: false,
});
