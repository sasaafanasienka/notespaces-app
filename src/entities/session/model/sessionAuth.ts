/**
 * Доступ к сессии как к зависимости движков (E2-S3, AC6).
 *
 * Зачем отдельный объект, а не хук: выгрузке проекции нужны не данные рендера,
 * а функции — «дай токен», «обнови пару», «какое поколение». Хук здесь
 * заставил бы сетевой слой зависеть от React.
 *
 * Токен не копируется и не кэшируется: каждая функция спрашивает движок в
 * момент вызова, поэтому ротация пары и logout видны сразу (AD-36).
 */

import { session } from '@/shared/lib/session';

import type { SessionAuth } from './types';

export const sessionAuth: SessionAuth = {
  getAccessToken: () => session.getAccessToken(),
  refreshAccess: () => session.refreshAccess(),
  getEpoch: () => session.getEpoch(),
  ensurePrincipal: () => session.ensurePrincipal(),
};
