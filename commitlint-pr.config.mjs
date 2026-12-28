import config from './commitlint.config.mjs';

// PR titles are squash commit subjects, not automatically generated merge commits.
export default { ...config, defaultIgnores: false };
