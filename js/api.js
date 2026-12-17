// عميل API: يحتفظ بنفس الواجهة القديمة (api.get/post/patch/upload) لكنه يتصل بـ Supabase مباشرة بدل خادم Express.
import { handle } from './backend/routes.js';
import { ApiError } from './backend/errors.js';

export { ApiError };
export const api = {
  get: (u) => handle('GET', u),
  post: (u, b = {}) => handle('POST', u, b),
  patch: (u, b) => handle('PATCH', u, b),
  upload: (u, file, extra = {}) => handle('POST', u, { file, ...extra }),
};
