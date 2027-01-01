# Flaire

A fashion store with a customer site, an admin panel and a REST API.

| Folder | What it is | Built with |
| --- | --- | --- |
| `frontend/` | Customer site | React, Vite, Tailwind CSS, GSAP |
| `admin/` | Admin panel | React, Vite, Tailwind CSS |
| `backend/` | REST API | Node.js, Express, MongoDB |

## Features

- Browse, search and filter products by category and type
- Cart with sizes and quantities, saved per account
- Checkout with Razorpay or cash on delivery
- Email sign-up with OTP, Google sign-in and password reset
- Order history and order details
- Admin panel for products, stock, orders and customer enquiries
- Contact form and newsletter emails

## Run it locally

You need Node.js 22 and a MongoDB database.

1. Create the settings files and fill them in:

   ```sh
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   cp admin/.env.example admin/.env
   ```

2. Start each app in its own terminal:

   ```sh
   cd backend && npm install && npm start
   cd frontend && npm install && npm run dev
   cd admin && npm install && npm run dev -- --port 5174
   ```

The store runs on http://localhost:5173 and the admin panel on
http://localhost:5174.

There is no public admin sign-up. Create the first admin by adding a document to
the `admins` collection with a bcrypt-hashed password.

## Tests

```sh
cd backend && npm test
```

GitHub runs the tests and builds both sites on every pull request.
