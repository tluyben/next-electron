import { NextRequest, NextResponse } from 'next/server';
import { getDb, type Note } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const db = getDb();
    const notes = db.prepare('SELECT * FROM notes ORDER BY created_at DESC').all() as Note[];
    return NextResponse.json({ notes });
  } catch (err) {
    console.error('[API] GET /api/data error:', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { title, content = '' } = body as { title: string; content?: string };

    if (!title?.trim()) {
      return NextResponse.json({ error: 'title is required' }, { status: 400 });
    }

    const db = getDb();
    const stmt = db.prepare('INSERT INTO notes (title, content) VALUES (?, ?)');
    const result = stmt.run(title.trim(), (content ?? '').trim());

    const note = db.prepare('SELECT * FROM notes WHERE id = ?').get(result.lastInsertRowid) as Note;
    return NextResponse.json({ note }, { status: 201 });
  } catch (err) {
    console.error('[API] POST /api/data error:', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const db = getDb();
    db.prepare('DELETE FROM notes WHERE id = ?').run(Number(id));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[API] DELETE /api/data error:', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
