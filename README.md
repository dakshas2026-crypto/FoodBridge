# FoodBridge — Full-stack starter

FoodBridge connects surplus-food donors with NGOs and volunteers.

## Stack
- Frontend: React + Vite
- Backend: Node.js + Express
- Database/auth/storage/realtime: Supabase (PostgreSQL)

## 1. Requirements
- Node.js 20+
- A Supabase project

## 2. Configure Supabase
1. Create a project at https://supabase.com.
2. Open SQL Editor and run `supabase/schema.sql`.
3. In Project Settings → API, copy the Project URL and anon key.
4. Create a Storage bucket named `food-images` and make it public (or adapt policies for private storage).

## 3. Configure environment
Copy `server/.env.example` to `server/.env` and fill in values.
Copy `client/.env.example` to `client/.env` and fill in values.
Never put the Supabase service-role key in the client.

## 4. Install and run
From the project root:

```bash
npm install
npm run install:all
npm run dev
```

Frontend: http://localhost:5173
Backend: http://localhost:4000

## 5. First admin
Register a normal account. In Supabase SQL Editor, update that user's `profiles.role` to `admin` using the user's UUID. Admin routes check the role from the database.

## Included functionality
- Email/password sign-up and sign-in via Supabase Auth
- Donor/NGO/volunteer role profiles
- Create and browse donations
- NGO request flow
- Donor approval/rejection
- Volunteer assignment and delivery status updates
- Admin overview and user/donation listing
- Food image upload
- PostgreSQL schema, constraints, indexes, and RLS policies

## Important production checklist
This is a runnable MVP foundation, not a deployed or independently audited production service. Before public launch:
- Verify NGOs and donors and define local operating procedures.
- Have a qualified food-safety professional review acceptance rules and handling requirements.
- Configure email templates, CAPTCHA, backups, monitoring, rate limits, and domain/HTTPS.
- Review RLS and API policies against your exact operating model.
- Add map/geocoding and SMS/WhatsApp providers only after creating and securing their API credentials.
