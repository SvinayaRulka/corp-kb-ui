import { GitHubApiError, fetchFile, updateNoteFile, createInboxFile } from './github.js';
import { buildInboxFile } from './inbox.js';
import { byId, setText, show, showError, showToast, setEditorStatus, setCaptureError, currentOnline, showView } from './app-ui.js';

export function createEditorController(context) {
  const { state, runStorageWrite, renderActiveNote, refreshOutboxBadge } = context;

  function openEditor() {
    const active = state.activeNote;
    if (!active) return;
    if (!active.sha) {
      showError('Нет sha текущей версии — обновите заметку перед редактированием.');
      return;
    }
    state.editor = {
      path: active.path,
      sha: active.sha,
      originalContent: active.content,
      localContent: active.content,
      noteId: active.id,
    };
    state.conflict = null;
    show(byId('conflict-panel'), false);
    const textarea = byId('editor-textarea');
    if (textarea) textarea.value = active.content;
    setText(byId('editor-path'), active.path);
    setEditorStatus('');
    showView('editor');
    if (textarea) textarea.focus();
  }

  async function handleConflict(editor, localContent, sessionId, config) {
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
    if (!isSameSession()) return;
    setEditorStatus('Конфликт версий: файл изменён в GitHub. Загружаем свежую версию…', true);
    try {
      const remote = await fetchFile(config, editor.path);
      if (!isSameSession()) return;
      state.conflict = {
        remoteContent: remote.content,
        remoteSha: remote.sha,
        remotePath: remote.path || editor.path,
      };
      setText(byId('conflict-local'), localContent);
      setText(byId('conflict-remote'), remote.content);
      show(byId('conflict-panel'), true);
      setEditorStatus('Файл изменён в GitHub. Сравните версии и выберите действие.', true);
    } catch (error) {
      if (!isSameSession()) return;
      setEditorStatus(`Конфликт версий, но свежую версию не удалось загрузить: ${error?.message || 'ошибка сети'}`, true);
    }
  }

  async function saveEditor() {
    const editor = state.editor;
    const config = state.config;
    if (!editor || !config) return;
    const sessionId = state.sessionId;
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
    const textarea = byId('editor-textarea');
    const content = textarea ? textarea.value : '';
    editor.localContent = content;
    if (!currentOnline()) {
      setEditorStatus('Нет сети — сохранение правок недоступно. Текст остался в редакторе.', true);
      return;
    }
    const saveButton = byId('editor-save-button');
    const overwriteButton = byId('conflict-overwrite-button');
    if (saveButton) saveButton.disabled = true;
    if (overwriteButton) overwriteButton.disabled = true;
    setEditorStatus('Сохранение…');
    try {
      const result = await updateNoteFile(config, editor.path, content, editor.sha, 'kb: update note from ui');
      if (!isSameSession()) return;
      editor.sha = result.sha;
      editor.originalContent = content;
      state.conflict = null;
      show(byId('conflict-panel'), false);
      if (state.activeNote && state.activeNote.id === editor.noteId) {
        state.activeNote.sha = result.sha;
        state.activeNote.content = content;
        state.activeNote.path = result.path || editor.path;
        try {
          await runStorageWrite(sessionId, () => state.storage.cacheNote({
            id: state.activeNote.id,
            path: state.activeNote.path,
            sha: result.sha,
            content,
          }));
        } catch {
          // cache is optional
        }
        if (!isSameSession()) return;
      }
      setEditorStatus('Сохранено.');
      showView('detail');
      renderActiveNote();
      showToast('Заметка сохранена.', state);
    } catch (error) {
      if (!isSameSession()) return;
      if (error instanceof GitHubApiError && error.isConflict) {
        await handleConflict(editor, content, sessionId, config);
      } else {
        setEditorStatus(error?.message || 'Не удалось сохранить заметку.', true);
      }
    } finally {
      if (saveButton) saveButton.disabled = false;
      if (overwriteButton) overwriteButton.disabled = false;
    }
  }

  async function overwriteWithConflict() {
    const editor = state.editor;
    const conflict = state.conflict;
    if (!editor || !conflict) return;
    editor.sha = conflict.remoteSha;
    state.conflict = null;
    show(byId('conflict-panel'), false);
    await saveEditor();
  }

  async function discardLocalEdits() {
    const editor = state.editor;
    const conflict = state.conflict;
    if (!editor || !conflict || !state.config) return;
    const sessionId = state.sessionId;
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config) && state.editor === editor;
    editor.sha = conflict.remoteSha;
    editor.originalContent = conflict.remoteContent;
    editor.localContent = conflict.remoteContent;
    const textarea = byId('editor-textarea');
    if (textarea) textarea.value = conflict.remoteContent;
    const activeNote = state.activeNote;
    if (activeNote && activeNote.id === editor.noteId) {
      const path = conflict.remotePath || editor.path;
      activeNote.sha = conflict.remoteSha;
      activeNote.content = conflict.remoteContent;
      activeNote.path = path;
      try {
        await runStorageWrite(sessionId, () => state.storage.cacheNote({
          id: activeNote.id,
          path,
          sha: conflict.remoteSha,
          content: conflict.remoteContent,
        }));
      } catch {
        // cache is optional
      }
      if (!isSameSession()) return;
    }
    if (!isSameSession()) return;
    state.conflict = null;
    show(byId('conflict-panel'), false);
    setEditorStatus('');
    showView('detail');
    renderActiveNote();
    showToast('Локальные правки отменены, показана версия из GitHub main.', state);
  }

  async function copyLocalConflict() {
    const textarea = byId('editor-textarea');
    const local = textarea ? textarea.value : (byId('conflict-local')?.textContent || '');
    try {
      await navigator.clipboard.writeText(local);
      showToast('Твоя версия скопирована в буфер обмена.', state);
    } catch {
      showToast('Не удалось скопировать автоматически — выделите текст вручную.', state);
    }
  }

  function openCaptureDialog() {
    const dialog = byId('capture-dialog');
    if (!dialog) return;
    setCaptureError('');
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    const textarea = byId('capture-text');
    if (textarea) textarea.focus();
  }

  function closeCaptureDialog() {
    const dialog = byId('capture-dialog');
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function resetCaptureForm() {
    const form = byId('capture-form');
    if (form) form.reset();
    setCaptureError('');
  }

  async function saveFragmentToInbox(documentData, options = {}) {
    const config = state.config;
    if (!config) return { status: 'ignored' };
    const sessionId = state.sessionId;
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
    const enqueue = async () => {
      if (!isSameSession()) return false;
      await runStorageWrite(sessionId, () => state.storage.enqueueOutbox({
        filename: documentData.filename,
        content: documentData.content,
      }));
      if (!isSameSession()) return false;
      await refreshOutboxBadge(sessionId);
      return isSameSession();
    };
    if (!currentOnline()) {
      if (!(await enqueue())) return { status: 'aborted' };
      return { status: 'queued', reason: 'offline' };
    }
    try {
      await createInboxFile(config, documentData.filename, documentData.content);
      if (!isSameSession()) return { status: 'aborted' };
      return { status: 'saved' };
    } catch (error) {
      if (!isSameSession()) return { status: 'aborted' };
      if (error instanceof GitHubApiError && error.isNetworkError) {
        if (!(await enqueue())) return { status: 'aborted' };
        return { status: 'queued', reason: 'network' };
      }
      throw error;
    }
  }

  async function submitCapture(event) {
    event.preventDefault();
    const config = state.config;
    if (!config) return;
    const sessionId = state.sessionId;
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
    const text = byId('capture-text')?.value || '';
    const url = byId('capture-url')?.value.trim() || '';
    const note = byId('capture-note')?.value.trim() || '';
    const source = byId('capture-source')?.value || 'manual';
    const device = byId('capture-device')?.value || 'ui';
    setCaptureError('');
    let documentData;
    try {
      documentData = buildInboxFile({ text, url, note, source, device, date: new Date() });
    } catch (error) {
      setCaptureError(error?.message || 'Проверьте поля формы.');
      return;
    }
    const submitButton = byId('capture-submit-button');
    if (submitButton) submitButton.disabled = true;
    try {
      const result = await saveFragmentToInbox(documentData);
      if (!isSameSession() || result.status === 'aborted' || result.status === 'ignored') return;
      closeCaptureDialog();
      resetCaptureForm();
      if (result.status === 'queued') {
        showToast(
          result.reason === 'offline'
            ? 'Нет сети — фрагмент сохранён в офлайн-очередь.'
            : 'Сеть недоступна — фрагмент сохранён в офлайн-очередь.',
          state,
        );
      } else {
        showToast('Фрагмент сохранён в inbox/. Нажмите «Разбор AI», чтобы создать заметку.', state);
      }
    } catch (error) {
      if (!isSameSession()) return;
      setCaptureError(error?.message || 'Не удалось сохранить фрагмент.');
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  }

  async function submitQuickCapture(event) {
    event.preventDefault();
    const config = state.config;
    if (!config) return;
    const input = byId('quick-capture-input');
    const submitButton = byId('quick-capture-submit');
    const text = input?.value || '';
    if (!text.trim()) {
      showToast('Введите текст заметки.', state);
      if (input) input.focus();
      return;
    }
    const sessionId = state.sessionId;
    const isSameSession = () => state.sessionId === sessionId && Boolean(state.config);
    let documentData;
    try {
      documentData = buildInboxFile({ text, source: 'manual', device: 'ui', date: new Date() });
    } catch (error) {
      showError(error?.message || 'Не удалось подготовить заметку.');
      return;
    }
    if (submitButton) submitButton.disabled = true;
    try {
      const result = await saveFragmentToInbox(documentData);
      if (!isSameSession() || result.status === 'aborted' || result.status === 'ignored') return;
      if (input) input.value = '';
      if (result.status === 'queued') {
        showToast(
          result.reason === 'offline'
            ? 'Нет сети — фрагмент сохранён в офлайн-очередь.'
            : 'Сеть недоступна — фрагмент сохранён в офлайн-очередь.',
          state,
        );
      } else {
        showToast('Сохранено в inbox/ · ждёт разбора AI.', state);
      }
    } catch (error) {
      if (!isSameSession()) return;
      showError(error?.message || 'Не удалось сохранить фрагмент.');
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  }

  return {
    openEditor,
    handleConflict,
    saveEditor,
    overwriteWithConflict,
    discardLocalEdits,
    copyLocalConflict,
    openCaptureDialog,
    closeCaptureDialog,
    resetCaptureForm,
    submitCapture,
    submitQuickCapture,
  };
}
