// Jarvis's conversation memory: every exchange goes into life_messages (the
// context converse() reads back). Telegram exchanges are also copied into
// sleipnir_chat, so the app shows one thread; the app's own `chat` action
// writes its rows there itself.
import { appText } from '../_shared/sleipnir/chat.ts';

// deno-lint-ignore no-explicit-any
type Db = any;

export async function remember(db: Db, userId: string, userText: string, reply: string, source: 'telegram' | 'app'): Promise<void> {
  await db.from('life_messages').insert([
    { user_id: userId, role: 'user', text: userText.slice(0, 4000) },
    { user_id: userId, role: 'assistant', text: reply.slice(0, 4000) },
  ]);
  if (source !== 'telegram') return;
  try {
    const mine = await db.from('sleipnir_chat')
      .insert([{ user_id: userId, role: 'owner', text: userText.slice(0, 4000) || '…', source: 'telegram' }]).select('id').single();
    if (mine.error) throw new Error(mine.error.message ?? String(mine.error));
    const { error } = await db.from('sleipnir_chat')
      .insert([{ user_id: userId, role: 'jarvis', text: appText(reply).slice(0, 4000), source: 'telegram', reply_to: mine.data.id }]);
    if (error) throw new Error(error.message ?? String(error));
  } catch (err) {
    console.error('life-bot: sleipnir_chat copy failed', err);
  }
}
