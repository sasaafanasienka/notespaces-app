import { describe, expect, it } from 'vitest';

import appConfig from '../../../app.json';
import { APP_NAME, APP_SLUG, APP_VERSION } from './app';

describe('shared/config/app', () => {
  it('exposes a non-empty application name', () => {
    expect(APP_NAME.trim()).not.toBe('');
    expect(APP_NAME).toBe(appConfig.expo.name);
  });

  it('exposes the application version used by app.json', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(APP_VERSION).toBe(appConfig.expo.version);
  });

  it('exposes the expo slug as the application slug', () => {
    expect(APP_SLUG).toBe(appConfig.expo.slug);
  });
});
