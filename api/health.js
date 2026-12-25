export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ ok: true, service: 'edge-xi', mode: 'read-only', timestamp: new Date().toISOString() });
}
