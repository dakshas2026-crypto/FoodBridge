import { supabaseFor } from './supabase.js';

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Sign in required' });
    const sb = supabaseFor(token);
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data.user) return res.status(401).json({ error: 'Invalid session' });
    const { data: profile, error: profileError } = await sb.from('profiles')
      .select('id, full_name, role, organization_name, is_verified')
      .eq('id', data.user.id).single();
    if (profileError || !profile) return res.status(403).json({ error: 'Profile not found' });
    req.sb = sb; req.user = data.user; req.profile = profile;
    next();
  } catch (e) { next(e); }
}

export function allowRoles(...roles) {
  return (req, res, next) => roles.includes(req.profile?.role)
    ? next() : res.status(403).json({ error: 'You do not have permission for this action' });
}
