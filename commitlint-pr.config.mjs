import config from './commitlint.config.mjs';

const SQUASH_PR_SUFFIX = / \(#\d+\)\s*$/;

// PR titles are squash commit subjects. GitHub appends " (#NNNN)" after merge, so length
// checks ignore that suffix. Dependabot titles like chore(deps): Bump ... stay valid.
export default {
  ...config,
  defaultIgnores: false,
  plugins: [
    {
      rules: {
        'header-max-length-squash': ({ header }, _when, max) => {
          const withoutSuffix = header.replace(SQUASH_PR_SUFFIX, '');
          const ok = withoutSuffix.length <= max;
          return [
            ok,
            `header must not be longer than ${max} characters (${header.length} with squash suffix, ${withoutSuffix.length} without)`,
          ];
        },
      },
    },
  ],
  rules: {
    ...config.rules,
    'header-max-length': [0],
    'header-max-length-squash': [2, 'always', 100],
    // Dependabot PR titles use sentence case ("Bump ...").
    'subject-case': [0],
  },
};
