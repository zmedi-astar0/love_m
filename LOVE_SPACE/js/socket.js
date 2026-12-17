// واجهة الزمن الحقيقي للتطبيق (التنفيذ الفعلي في backend/realtime.js فوق Supabase Realtime).
export { emitAck, refreshSession, connectSocket, disconnectSocket } from './backend/realtime.js';
