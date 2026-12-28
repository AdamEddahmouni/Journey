import config from './commitlint.config.mjs';

// Squash merges append " (#NNNN)" after the PR title lands on main, so PR titles reserve that space.
const SQUASH_SUFFIX_RESERVE = 8; // ' (#1234)'
const HEADER_MAX = 100 - SQUASH_SUFFIX_RESERVE;

export default {
  ...config,
  defaultIgnores: false,
  plugins: [
    {
      rules: {
        'journey-subject-case': ({ scope, subject }) => {
          if (scope === 'deps' || scope === 'deps-dev') {
            return [true, ''];
          }
          if (!subject) {
            return [false, 'subject may not be empty'];
          }
          if (subject[0] !== subject[0].toLowerCase()) {
            return [false, `subject must be lower-case, found ${subject}`];
          }
          return [true, ''];
        },
      },
    },
  ],
  rules: {
    ...config.rules,
    'header-max-length': [2, 'always', HEADER_MAX],
    'subject-case': [0],
    'journey-subject-case': [2, 'always'],
  },
};
