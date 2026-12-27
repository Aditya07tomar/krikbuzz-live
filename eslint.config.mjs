import security from 'eslint-plugin-security';

export default [
  { ignores: ['build/**', 'dist/**', 'node_modules/**'] },
  {
    files: ['*.mjs', 'public/*.js', 'functions/**/*.js', 'scripts/*.mjs'],
    plugins: { security },
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',
      'security/detect-eval-with-expression': 'error',
      'security/detect-new-buffer': 'error',
      'security/detect-possible-timing-attacks': 'warn',
      'security/detect-child-process': 'warn',
      'security/detect-unsafe-regex': 'warn'
    }
  }
];
