/**
 * Finds an item an Ask answer cites when the backup's index doesn't hold it: a deleted voicemail,
 * a photo with no date, an old message past what the index reads. Same engine calls as the screens.
 */
import { clearWithBackup } from '../../lib/backupCaches';
import { sidecarCall } from '../../lib/ipc';
import { normalizeMessage, normalizeVoicemail, normalizeWhatsApp, type RawVoicemail } from '../../hooks/useTimeline';
import type { Conversation, Message } from '../../hooks/useMessages';
import type { PhotoAsset } from '../../types';
import type { WhatsAppConversation, WhatsAppMessage } from '../../types/whatsapp';
import type { TimelineEntry } from '../../types/timeline';
import type { AskRef } from './askRefs';

// Lists read once per backup (and again only after a failure)
const lists = new Map<string, Promise<any>>();
clearWithBackup(() => lists.clear());
function readOnce<T>(udid: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const key = `${udid}|${method}|${JSON.stringify(params)}`;
  let p = lists.get(key);
  if (!p) {
    p = sidecarCall<T>(method, { udid, ...params });
    p.catch(() => lists.delete(key));
    lists.set(key, p);
  }
  return p as Promise<T>;
}

async function oneMessage(udid: string, chatId: number, messageId: number, wa: boolean): Promise<TimelineEntry | null> {
  const pos = await sidecarCall<{ offset: number; found: boolean }>(
    wa ? 'get_whatsapp_message_offset' : 'get_message_offset', { udid, chat_id: chatId, message_id: messageId },
  );
  if (!pos?.found) return null;
  const page = await sidecarCall<{ messages?: (Message | WhatsAppMessage)[] }>(
    wa ? 'get_whatsapp_messages' : 'get_messages', { udid, chat_id: chatId, offset: Math.max(0, pos.offset - 2), limit: 5 },
  );
  const msg = (page?.messages ?? []).find(m => Number(m.message_id) === messageId);
  if (!msg) return null;
  const { conversations } = await readOnce<{ conversations?: (Conversation | WhatsAppConversation)[] }>(
    udid, wa ? 'list_whatsapp_chats' : 'list_conversations',
  );
  const conv = (conversations ?? []).find(c => Number(c.chat_id) === chatId);
  if (!conv) return null;
  return wa
    ? normalizeWhatsApp(msg as WhatsAppMessage, conv as WhatsAppConversation)
    : normalizeMessage(msg as Message, conv as Conversation);
}

/** The record a ref names, read from the engine; null when it can't be found. */
export async function resolveRef(udid: string, ref: AskRef): Promise<TimelineEntry | null> {
  const [kind, ...parts] = ref.ref.split(':');
  const rest = ref.ref.slice(kind.length + 1);
  switch (kind) {
    case 'msg':
    case 'att':
    case 'wa':
    case 'waatt':
      return oneMessage(udid, Number(parts[0]), Number(parts[1]), kind.startsWith('wa'));
    case 'vm': {
      const { voicemails } = await readOnce<{ voicemails?: RawVoicemail[] }>(udid, 'list_voicemails', { include_deleted: true });
      const vm = (voicemails ?? []).find(v => String(v.id) === rest);
      return vm ? normalizeVoicemail(vm) : null;
    }
    case 'photo': {
      const asset = await sidecarCall<PhotoAsset & { error?: string }>('get_photo_metadata', { udid, asset_uuid: rest });
      if (!asset || asset.error || !asset.file_hash) return null;
      return {
        id: `photo:${rest}`,
        type: 'photo',
        timestamp: asset.date_created ?? '',
        contactName: null,
        contactIdentifier: null,
        photo: {
          filename: asset.filename,
          fileHash: asset.file_hash,
          kind: asset.kind,
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
        },
      };
    }
    default:
      return null;
  }
}
