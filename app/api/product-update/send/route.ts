import { NextRequest, NextResponse } from 'next/server';

/** Legacy audience sender is retired until a ledger-backed campaign dispatcher is reviewed. */
export async function POST(request: NextRequest) {
  const expectedKey = process.env.EDITORIAL_API_KEY;
  if (!expectedKey) {
    return NextResponse.json({ error: 'EDITORIAL_API_KEY not configured' }, { status: 503 });
  }
  if (request.headers.get('authorization') !== `Bearer ${expectedKey}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json(
    { error: 'Marketing delivery is disabled pending ledger-backed dispatch review.' },
    { status: 503 },
  );
}
