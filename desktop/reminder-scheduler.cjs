// Local, bounded polling. Reminders remain persisted if the process is closed.
function startReminderScheduler({ origin, deliver, fetcher = fetch, intervalMs = 15000, onError = () => {} }) {
  let running = false, stopped = false;
  const pending = new Set();
  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      const response = await fetcher(origin + '/api/reminders/due', { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Não foi possível consultar os lembretes.');
      const result = await response.json();
      for (const reminder of (result.reminders || []).slice(0, 3)) {
        if (stopped || pending.has(reminder.id)) continue;
        pending.add(reminder.id);
        try {
          await deliver(reminder);
          const acknowledged = await fetcher(origin + '/api/reminders/' + encodeURIComponent(reminder.id) + '/notified', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ due_at: reminder.due_at }), signal: AbortSignal.timeout(5000)
          });
          if (!acknowledged.ok) throw new Error('O lembrete foi exibido, mas não foi possível registrar a notificação.');
        } catch (error) { if (!stopped) onError(error); } finally { pending.delete(reminder.id); }
      }
    } catch (error) { if (!stopped) onError(error); }
    finally { running = false; }
  }
  const timer = setInterval(tick, intervalMs);timer.unref?.();
  tick();
  return { tick, stop() { stopped = true; clearInterval(timer); } };
}
module.exports = { startReminderScheduler };
