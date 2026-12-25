const features = ['books', 'catalog', 'library', 'player', 'settings', 'torrent']
const TEST_FILES = '\\.test\\.(ts|tsx)$'

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Keep imports one-way. Extract shared contracts instead of importing back.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-unresolvable',
      severity: 'error',
      comment: 'Every import must resolve so layer checks cannot be bypassed.',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'types-are-leaves',
      severity: 'error',
      comment: 'API types may only depend on other API types.',
      from: { path: '^src/types/' },
      to: { pathNot: '^src/types/' },
    },
    {
      name: 'lib-only-lower',
      severity: 'error',
      comment: 'lib is the lowest runtime layer. It cannot depend on UI or state.',
      from: { path: '^src/lib/', pathNot: TEST_FILES },
      to: { path: '^src/', pathNot: '^src/(lib|types)/' },
    },
    {
      name: 'store-only-lower',
      severity: 'error',
      comment: 'State must not depend on components, features, pages, or app composition.',
      from: { path: '^src/store/', pathNot: TEST_FILES },
      to: { path: '^src/', pathNot: '^src/(store|lib|types)/' },
    },
    {
      name: 'components-presentational',
      severity: 'error',
      comment: 'Components are presentational. State and feature behavior belong elsewhere.',
      from: { path: '^src/components/', pathNot: TEST_FILES },
      to: { path: '^src/', pathNot: '^src/(components|lib|types)/' },
    },
    {
      name: 'features-only-lower',
      severity: 'error',
      comment: 'Features must not depend on route screens or the app shell.',
      from: { path: '^src/features/', pathNot: TEST_FILES },
      to: { path: '^src/', pathNot: '^src/(features|components|store|lib|types)/' },
    },
    ...features.map(name => ({
      name: `feature-${name}-isolated`,
      severity: 'error',
      comment:
        'Features stay isolated. Move shared code to a lower layer instead of importing another feature.',
      from: { path: `^src/features/${name}/` },
      to: { path: '^src/features/', pathNot: `^src/features/${name}/` },
    })),
    {
      name: 'pages-only-lower',
      severity: 'error',
      comment: 'Pages may only compose features, shared components, state, lib, and types.',
      from: { path: '^src/pages/', pathNot: TEST_FILES },
      to: { path: '^src/', pathNot: '^src/(pages|components|features|store|lib|types)/' },
    },
    {
      name: 'pages-no-cross-page',
      severity: 'error',
      comment: 'Pages are route screens and must not import other pages.',
      from: { path: '^src/pages/', pathNot: TEST_FILES },
      to: { path: '^src/pages/' },
    },
    {
      name: 'main-bootstraps-app-only',
      severity: 'error',
      comment: 'main.tsx should only bootstrap app composition and global styles.',
      from: { path: '^src/main\\.tsx$' },
      to: { path: '^src/', pathNot: '^src/(app|styles)/' },
    },
    {
      name: 'production-no-test',
      severity: 'error',
      comment: 'Production code must never import test support modules.',
      from: { path: '^src/', pathNot: `(${TEST_FILES}|^src/test/)` },
      to: { path: '^src/test/' },
    },
    {
      name: 'test-utils-leaves',
      severity: 'error',
      comment: 'Test support may only depend on other test support modules and types.',
      from: { path: '^src/test/' },
      to: { path: '^src/', pathNot: '^src/(test|types)/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|coverage|node_modules)/' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
}
