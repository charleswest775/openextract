import { useState, useMemo } from 'react';
import { sidecarCall } from '../../lib/ipc';
import { formatRelative } from '../../lib/dates';
import { groupByDay, isOffDay } from '../../lib/dayGroups';
import { RecoverIcon } from '../shared/Icons';
import ChatBubble from './ChatBubble';
import { ReportProblemButton } from '../shared/Feedback';
import PageHeader from '../shared/PageHeader';
import Highlight from '../shared/Highlight';
import { matches } from '../../lib/search';
import EmptyState from '../shared/EmptyState';
import SaveDialog, { RECORD_FORMATS, SaveButtons, type SaveScope } from '../shared/SaveDialog';
import { useSaveAction } from '../../hooks/useSaveAction';
import { plural, saveRecoveredMessages, type RecordFormat } from '../../lib/saveData';
import { DELETED_WHATSAPP_NOTE } from '../../lib/whatsapp';

type RecoverySource = 'recently_deleted' | 'orphaned';

interface RecoveredConversation {
  recovery_id: string;
  source: RecoverySource;
  chat_id: number | null;
  chat_identifier: string;
  display_name: string;
  service: string;
  is_group: boolean;
  message_count: number;
  last_message_date: string;
  last_message_preview: string;
}

interface RecoveredMessage {
  message_id: number;
  text: string | null;
  message_type: string;
  date: string;
  is_from_me: boolean;
  sender: string;
  sender_handle: string;
  has_attachments: boolean;
  is_reaction: boolean;
  source: RecoverySource;
  deleted_date: string | null;
}

interface RecoveryResult {
  conversations: RecoveredConversation[];
  messages_by_conversation: Record<string, RecoveredMessage[]>;
  scanned: { recently_deleted: number; orphaned: number };
  schema_support: { recently_deleted: boolean };
}

interface Props {
  udid: string;
  /** What the top search box holds; the list shows only conversations that match. */
  query: string;
  /** The backup has WhatsApp: say that its deleted messages can't be found here, and why. */
  whatsapp?: boolean;
}

function sourceLabel(source: RecoverySource): string {
  return source === 'recently_deleted' ? 'Recently Deleted' : 'Left behind';
}

function sourceBadgeClass(source: RecoverySource): string {
  return source === 'recently_deleted'
    ? 'bg-amber-50 text-amber-700 border-amber-200'
    : 'bg-sand text-text-secondary border-rule';
}

export default function RecordRecoveryView({ udid, query, whatsapp = false }: Props) {
  const [scanned, setScanned] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RecoveryResult | null>(null);
  const [activeRecoveryId, setActiveRecoveryId] = useState<string | null>(null);
  // Which Save's dialog is open: the conversations the list shows, or every one
  const [choosing, setChoosing] = useState<SaveScope | null>(null);
  const [savingScope, setSavingScope] = useState<SaveScope>('shown');
  const { busy: exporting, run } = useSaveAction('record_recovery');

  async function runScan() {
    setScanning(true);
    setError(null);
    try {
      const r = await sidecarCall<RecoveryResult>('recover_messages', { udid });
      setResult(r);
      setScanned(true);
      setActiveRecoveryId(r.conversations[0]?.recovery_id ?? null);
    } catch (e: any) {
      setError(e?.message || 'Recovery scan failed');
    } finally {
      setScanning(false);
    }
  }

  // Save saves the conversations the list shows (a search), each with every message found in it;
  // Save all every one (SaveButtons). Every format from the engine; the PDF printed by Chromium
  // from its print-ready page.
  function handleExport(format: RecordFormat) {
    const scope = choosing ?? 'shown';
    setChoosing(null);
    setSavingScope(scope);
    const narrowed = filteredConversations.length < conversations.length;
    run(() => saveRecoveredMessages(udid, format,
      scope === 'shown' && narrowed ? filteredConversations.map(c => c.recovery_id) : undefined));
  }

  const conversations = result?.conversations ?? [];
  const filteredConversations = useMemo(() => conversations.filter(c => matches(
    query,
    c.display_name, c.chat_identifier, c.last_message_preview,
    ...(result?.messages_by_conversation[c.recovery_id] ?? []).map(m => m.text),
  )), [conversations, result, query]);

  const activeConvo = conversations.find(c => c.recovery_id === activeRecoveryId) ?? null;
  const activeMessages = activeRecoveryId
    ? result?.messages_by_conversation[activeRecoveryId] ?? []
    : [];

  // Days in order, each once (src/lib/dayGroups.ts)
  const groupedMessages = useMemo(() => groupByDay(activeMessages), [activeMessages]);

  // ── Pre-scan / scanning / error states ────────────────────────────────────

  if (!scanned || scanning) {
    return (
      <div className="h-full flex flex-col">
        <PageHeader title="Recover deleted messages" />
        <EmptyState
          icon={RecoverIcon}
          title={scanning ? 'Looking for deleted messages…' : 'Look for deleted messages'}
          detail={scanning ? undefined : (
            <>
              OpenExtract looks for deleted iMessages and texts in two places: the iPhone's Recently
              Deleted folder (iOS 16 and later, kept for up to 30 days), and messages left behind after
              their conversation was deleted. Whatever it finds is shown in its original conversation
              where possible.
              {whatsapp && <span className="block mt-2">{DELETED_WHATSAPP_NOTE}</span>}
            </>
          )}
          action={scanning ? undefined : (
            <>
              <button onClick={runScan} className="hearth-primary-btn">
                <RecoverIcon size={18} />
                Look for deleted messages
              </button>
              {error && (
                <div role="alert" className="mt-4 p-3 rounded-xl border border-border-strong bg-surface text-sm text-apple-error max-w-md">
                  {error}
                  <div><ReportProblemButton error={error} area="record_recovery" className="mt-1.5" /></div>
                </div>
              )}
            </>
          )}
        />
      </div>
    );
  }

  // ── Results: conversation-thread layout ───────────────────────────────────

  const found = result!.scanned;
  const summary = [
    result!.schema_support.recently_deleted
      ? `${found.recently_deleted.toLocaleString()} from Recently Deleted`
      : 'Recently Deleted isn\'t readable on this iOS version',
    `${found.orphaned.toLocaleString()} left behind`,
  ].join(' · ');

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Recover deleted messages"
        count={summary}
        actions={
          <>
            <button onClick={runScan} className="hearth-ghost-btn">
              <RecoverIcon size={18} />
              Look again
            </button>
            <SaveButtons
              onSave={setChoosing}
              narrowed={filteredConversations.length < conversations.length}
              busy={exporting}
              busyScope={savingScope}
              disabled={filteredConversations.length === 0}
            />
          </>
        }
      />

      <div className="flex-1 flex min-h-0">
        {/* Conversation list */}
        <div className="w-[300px] flex-shrink-0 border-r border-rule flex flex-col">
          <div className="flex-1 overflow-y-auto">
            {filteredConversations.map((c) => (
              <button
                key={c.recovery_id}
                onClick={() => setActiveRecoveryId(c.recovery_id)}
                aria-current={activeRecoveryId === c.recovery_id ? 'true' : undefined}
                className={`w-full px-3 py-2.5 text-left border-b border-rule transition-colors ${
                  activeRecoveryId === c.recovery_id ? 'bg-accent-wash' : 'hover:bg-surface'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-text-primary truncate flex-1 min-w-0">
                    <Highlight text={c.display_name || c.chat_identifier || 'Unknown'} query={query} />
                  </span>
                  <span className="text-xs text-text-tertiary flex-shrink-0">
                    {formatRelative(c.last_message_date)}
                  </span>
                </div>
                <div className="text-xs text-text-secondary truncate mt-0.5">
                  {c.last_message_preview || <span className="italic">[no preview]</span>}
                </div>
                <div className="flex items-center gap-1.5 mt-1">
                  <span className={`inline-block text-xs px-2 py-0.5 rounded-full border ${sourceBadgeClass(c.source)}`}>
                    {sourceLabel(c.source)}
                  </span>
                  <span className="text-xs text-text-tertiary">
                    {plural(c.message_count, 'message')}
                    {c.service && c.service !== 'iMessage' && ` · ${c.service}`}
                  </span>
                </div>
              </button>
            ))}
            {filteredConversations.length === 0 && (
              <div className="p-4 text-sm text-text-secondary text-center">
                {conversations.length === 0
                  ? 'No deleted messages were found in this backup.'
                  : 'No conversations match your search.'}
              </div>
            )}
          </div>
        </div>

        {/* Message thread */}
        <div className="flex-1 flex flex-col min-w-0">
          {activeConvo ? (
            <>
              <div className="px-5 py-3 border-b border-rule flex items-center gap-3">
                <div className="flex-1 min-w-0 overflow-hidden">
                  <div className="flex items-center gap-2">
                    <div className="text-base font-semibold text-text-primary truncate">
                      {activeConvo.display_name || activeConvo.chat_identifier || 'Unknown'}
                    </div>
                    <span className={`inline-block text-xs px-2 py-0.5 rounded-full border flex-shrink-0 ${sourceBadgeClass(activeConvo.source)}`}>
                      {sourceLabel(activeConvo.source)}
                    </span>
                  </div>
                  <div className="text-xs text-text-secondary truncate">
                    {plural(activeConvo.message_count, 'recovered message')}
                    {activeConvo.is_group && ' · Group'}
                    {activeConvo.source === 'orphaned' && ' · its conversation was deleted'}
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4">
                {groupedMessages.map((group) => (
                  <div key={group.key}>
                    <div className="text-center my-3">
                      <span className="text-xs text-text-secondary bg-sand px-3 py-0.5 rounded-full">
                        {group.label}
                      </span>
                    </div>
                    {group.messages.map((msg) => (
                      <ChatBubble
                        key={msg.message_id}
                        message={msg}
                        showSender={activeConvo.is_group}
                        udid={udid}
                        showDate={isOffDay(msg.date, group)}
                      />
                    ))}
                  </div>
                ))}
                {activeMessages.length === 0 && (
                  <div className="text-center py-12 text-sm text-text-secondary">
                    No messages in this conversation.
                  </div>
                )}
              </div>
            </>
          ) : (
            <EmptyState
              icon={RecoverIcon}
              title={conversations.length === 0 ? 'Nothing to recover' : 'Pick a conversation to read it'}
              detail={conversations.length === 0 || whatsapp ? (
                <>
                  {conversations.length === 0 && 'No deleted iMessages or texts were found in this backup. Recently Deleted only keeps messages for 30 days, so a backup made at another time may hold different ones.'}
                  {whatsapp && <span className={conversations.length === 0 ? 'block mt-2' : undefined}>{DELETED_WHATSAPP_NOTE}</span>}
                </>
              ) : undefined}
            />
          )}
        </div>
      </div>
      {choosing && (
        <SaveDialog
          title={choosing === 'shown' && filteredConversations.length < conversations.length
            ? `Save recovered messages from ${plural(filteredConversations.length, 'conversation')}`
            : 'Save all recovered messages'}
          formats={RECORD_FORMATS}
          onSave={handleExport}
          onCancel={() => setChoosing(null)}
        />
      )}
    </div>
  );
}
