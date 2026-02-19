'use client';

import { useEffect, useState } from 'react';
import type { Note } from '@/lib/db';

export default function HomePage() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function loadNotes() {
    setLoading(true);
    const res = await fetch('/api/data');
    const data = await res.json();
    setNotes(data.notes ?? []);
    setLoading(false);
  }

  useEffect(() => { loadNotes(); }, []);

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), content: content.trim() }),
      });
      if (!res.ok) throw new Error(await res.text());
      setTitle('');
      setContent('');
      await loadNotes();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function deleteNote(id: number) {
    await fetch(`/api/data?id=${id}`, { method: 'DELETE' });
    await loadNotes();
  }

  return (
    <main style={{ maxWidth: 720, margin: '0 auto', padding: '2rem 1rem' }}>
      <h1 style={{ fontSize: '1.8rem', marginBottom: '0.25rem' }}>Next Electron Sample</h1>
      <p style={{ color: '#666', marginBottom: '2rem' }}>
        Notes stored in SQLite · packaged with Electron
      </p>

      <form onSubmit={addNote} style={{ background: '#fff', borderRadius: 8, padding: '1.5rem', marginBottom: '2rem', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
        <h2 style={{ fontSize: '1rem', marginBottom: '1rem', fontWeight: 600 }}>Add a note</h2>
        <div style={{ marginBottom: '0.75rem' }}>
          <input
            type="text"
            placeholder="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            style={{ width: '100%', padding: '0.5rem 0.75rem', border: '1px solid #ddd', borderRadius: 6, fontSize: '0.95rem' }}
          />
        </div>
        <div style={{ marginBottom: '1rem' }}>
          <textarea
            placeholder="Content (optional)"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            style={{ width: '100%', padding: '0.5rem 0.75rem', border: '1px solid #ddd', borderRadius: 6, fontSize: '0.95rem', resize: 'vertical' }}
          />
        </div>
        {error && <p style={{ color: 'red', marginBottom: '0.75rem', fontSize: '0.85rem' }}>{error}</p>}
        <button
          type="submit"
          disabled={saving}
          style={{ padding: '0.5rem 1.25rem', background: '#0070f3', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: '0.9rem' }}
        >
          {saving ? 'Saving…' : 'Add Note'}
        </button>
      </form>

      <section>
        <h2 style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '1rem' }}>Notes</h2>
        {loading ? (
          <p style={{ color: '#999' }}>Loading…</p>
        ) : notes.length === 0 ? (
          <p style={{ color: '#999' }}>No notes yet. Add one above!</p>
        ) : (
          <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {notes.map((note) => (
              <li key={note.id} style={{ background: '#fff', borderRadius: 8, padding: '1rem 1.25rem', boxShadow: '0 1px 3px rgba(0,0,0,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <strong style={{ display: 'block', marginBottom: '0.25rem' }}>{note.title}</strong>
                  {note.content && <p style={{ color: '#555', fontSize: '0.9rem' }}>{note.content}</p>}
                  <time style={{ fontSize: '0.75rem', color: '#999', display: 'block', marginTop: '0.5rem' }}>
                    {new Date(note.created_at).toLocaleString()}
                  </time>
                </div>
                <button
                  onClick={() => deleteNote(note.id)}
                  style={{ background: 'none', border: '1px solid #ddd', borderRadius: 4, padding: '0.25rem 0.5rem', cursor: 'pointer', color: '#c00', fontSize: '0.8rem', flexShrink: 0, marginLeft: '1rem' }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
