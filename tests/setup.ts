import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { clearRegisteredSecrets } from '../src/main/core/redact';

afterEach(() => {
  clearRegisteredSecrets();
});
