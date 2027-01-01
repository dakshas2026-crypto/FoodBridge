import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, allowRoles } from './middleware.js';

const app = express();
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || 'http://localhost:5173' }));
app.use(express.json({ limit: '2mb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 120 }));

const donationInput = z.object({
  food_name: z.string().trim().min(2).max(100),
  category: z.enum(['Prepared meals','Bakery','Fruits & vegetables','Packaged food','Other']),
  description: z.string().max(1000).optional().default(''),
  image_url: z.string().url().optional().or(z.literal('')).default(''),
  quantity: z.number().positive().max(100000),
  quantity_unit: z.enum(['kg','meals','packets','boxes']).default('meals'),
  servings: z.number().int().positive().max(100000),
  food_type: z.enum(['Vegetarian','Non-vegetarian','Vegan','Unknown']),
  prepared_at: z.string().datetime(),
  safe_until: z.string().datetime(),
  pickup_address: z.string().trim().min(5).max(300),
  city: z.string().trim().min(2).max(100),
  allergen_info: z.string().max(500).optional().default(''),
  storage_info: z.string().max(500).optional().default('')
}).refine(v => new Date(v.safe_until) > new Date(v.prepared_at), {
  message: 'Safe-until time must be after preparation time', path: ['safe_until']
});

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'FoodBridge API' }));

app.get('/api/donations', async (req, res, next) => {
  try {
    const sb = req.headers.authorization ? (await import('./supabase.js')).supabaseFor(req.headers.authorization.replace(/^Bearer /, '')) : (await import('./supabase.js')).supabaseFor();
    let query = sb.from('donations').select('*, profiles:donor_id(full_name, organization_name)').eq('status', 'available').gt('safe_until', new Date().toISOString()).order('created_at', { ascending: false });
    if (req.query.city) query = query.ilike('city', `%${String(req.query.city).slice(0,100)}%`);
    if (req.query.category) query = query.eq('category', req.query.category);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ donations: data });
  } catch (e) { next(e); }
});

app.use('/api', requireAuth);

app.get('/api/me', (req, res) => res.json({ user: req.user, profile: req.profile }));

app.patch('/api/profile', async (req, res, next) => {
  try {
    const schema = z.object({ full_name: z.string().trim().min(2).max(100), phone: z.string().max(30).optional().default(''), address: z.string().max(300).optional().default(''), city: z.string().max(100).optional().default(''), organization_name: z.string().max(150).optional().default('') });
    const input = schema.parse(req.body);
    const { data, error } = await req.sb.from('profiles').update(input).eq('id', req.user.id).select().single();
    if (error) throw error;
    res.json({ profile: data });
  } catch (e) { next(e); }
});

app.post('/api/donations', allowRoles('donor','admin'), async (req, res, next) => {
  try {
    const input = donationInput.parse(req.body);
    if (new Date(input.safe_until) <= new Date()) return res.status(400).json({ error: 'The safe-until time must be in the future' });
    const { data, error } = await req.sb.from('donations').insert({ ...input, donor_id: req.user.id }).select().single();
    if (error) throw error;
    res.status(201).json({ donation: data });
  } catch (e) { next(e); }
});

app.get('/api/my-donations', async (req, res, next) => {
  try {
    let query = req.sb.from('donations').select('*').order('created_at', { ascending: false });
    if (req.profile.role !== 'admin') query = query.eq('donor_id', req.user.id);
    const { data, error } = await query;
    if (error) throw error;
    res.json({ donations: data });
  } catch (e) { next(e); }
});

app.post('/api/donations/:id/request', allowRoles('ngo'), async (req, res, next) => {
  try {
    const schema = z.object({ requested_quantity: z.number().positive().max(100000), note: z.string().max(500).optional().default('') });
    const input = schema.parse(req.body);
    const { data: donation, error: dErr } = await req.sb.from('donations').select('*').eq('id', req.params.id).single();
    if (dErr || !donation) return res.status(404).json({ error: 'Donation not found' });
    if (donation.status !== 'available' || new Date(donation.safe_until) <= new Date()) return res.status(409).json({ error: 'This donation is no longer available' });
    if (input.requested_quantity > donation.quantity) return res.status(400).json({ error: 'Requested quantity exceeds available quantity' });
    const { data, error } = await req.sb.from('food_requests').insert({ donation_id: donation.id, ngo_id: req.user.id, requested_quantity: input.requested_quantity, note: input.note }).select().single();
    if (error) throw error;
    res.status(201).json({ request: data });
  } catch (e) { next(e); }
});

app.get('/api/requests', async (req, res, next) => {
  try {
    let query = req.sb.from('food_requests').select('*, donations(food_name, quantity, quantity_unit, pickup_address, city, donor_id)').order('created_at', { ascending: false });
    if (req.profile.role === 'ngo') query = query.eq('ngo_id', req.user.id);
    else if (req.profile.role === 'donor') {
      const { data: own } = await req.sb.from('donations').select('id').eq('donor_id', req.user.id);
      query = query.in('donation_id', (own || []).map(x => x.id).length ? (own || []).map(x => x.id) : ['00000000-0000-0000-0000-000000000000']);
    } else if (req.profile.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
    const { data, error } = await query;
    if (error) throw error;
    res.json({ requests: data });
  } catch (e) { next(e); }
});

app.patch('/api/requests/:id/status', allowRoles('donor','admin'), async (req, res, next) => {
  try {
    const { status } = z.object({ status: z.enum(['approved','rejected']) }).parse(req.body);
    const { data: request, error: rErr } = await req.sb.from('food_requests').select('*, donations!inner(donor_id)').eq('id', req.params.id).single();
    if (rErr || !request) return res.status(404).json({ error: 'Request not found' });
    if (req.profile.role !== 'admin' && request.donations.donor_id !== req.user.id) return res.status(403).json({ error: 'Not your donation' });
    const { data, error } = await req.sb.from('food_requests').update({ status }).eq('id', req.params.id).select().single();
    if (error) throw error;
    if (status === 'approved') await req.sb.from('deliveries').insert({ request_id: data.id, donation_id: data.donation_id, status: 'awaiting_volunteer' });
    res.json({ request: data });
  } catch (e) { next(e); }
});

app.get('/api/deliveries', async (req, res, next) => {
  try {
    let query = req.sb.from('deliveries').select('*, donations(food_name, pickup_address, city), food_requests(ngo_id, requested_quantity)').order('created_at', { ascending: false });
    if (req.profile.role === 'volunteer') query = query.or(`volunteer_id.eq.${req.user.id},volunteer_id.is.null`);
    else if (req.profile.role === 'ngo') {
      const { data: requests } = await req.sb.from('food_requests').select('id').eq('ngo_id', req.user.id);
      query = query.in('request_id', (requests || []).map(x => x.id).length ? (requests || []).map(x => x.id) : ['00000000-0000-0000-0000-000000000000']);
    } else if (req.profile.role !== 'admin' && req.profile.role !== 'donor') return res.status(403).json({ error: 'Not allowed' });
    const { data, error } = await query;
    if (error) throw error;
    res.json({ deliveries: data });
  } catch (e) { next(e); }
});

app.patch('/api/deliveries/:id', allowRoles('volunteer','admin'), async (req, res, next) => {
  try {
    const input = z.object({ status: z.enum(['accepted','picked_up','delivered']) }).parse(req.body);
    const { data: current, error: cErr } = await req.sb.from('deliveries').select('*').eq('id', req.params.id).single();
    if (cErr || !current) return res.status(404).json({ error: 'Delivery not found' });
    if (current.volunteer_id && current.volunteer_id !== req.user.id && req.profile.role !== 'admin') return res.status(403).json({ error: 'Already assigned to another volunteer' });
    const update = { status: input.status, volunteer_id: current.volunteer_id || req.user.id };
    if (input.status === 'picked_up') update.picked_up_at = new Date().toISOString();
    if (input.status === 'delivered') update.delivered_at = new Date().toISOString();
    const { data, error } = await req.sb.from('deliveries').update(update).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ delivery: data });
  } catch (e) { next(e); }
});

app.get('/api/admin/overview', allowRoles('admin'), async (req, res, next) => {
  try {
    const [users, donations, requests, deliveries] = await Promise.all([
      req.sb.from('profiles').select('id,role', { count: 'exact' }),
      req.sb.from('donations').select('id,status,quantity', { count: 'exact' }),
      req.sb.from('food_requests').select('id,status', { count: 'exact' }),
      req.sb.from('deliveries').select('id,status', { count: 'exact' })
    ]);
    for (const r of [users, donations, requests, deliveries]) if (r.error) throw r.error;
    res.json({ users: users.count, donations: donations.count, requests: requests.count, deliveries: deliveries.count,
      roleCounts: (users.data || []).reduce((a,u) => (a[u.role]=(a[u.role]||0)+1,a), {}),
      donationStatuses: (donations.data || []).reduce((a,d) => (a[d.status]=(a[d.status]||0)+1,a), {}) });
  } catch (e) { next(e); }
});

app.get('/api/admin/users', allowRoles('admin'), async (req, res, next) => {
  try { const { data, error } = await req.sb.from('profiles').select('*').order('created_at', { ascending: false }); if (error) throw error; res.json({ users: data }); }
  catch (e) { next(e); }
});

app.use((err, _req, res, _next) => {
  console.error(err);
  const status = err.name === 'ZodError' ? 400 : 500;
  res.status(status).json({ error: status === 400 ? err.issues.map(x => x.message).join(', ') : (err.message || 'Server error') });
});

const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`FoodBridge API listening on ${port}`));
