/** Server-side Stripe client. Never import this on the frontend. */
const Stripe = require('stripe');

let client = null;

function getStripe() {
    if (client) return client;
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY is not configured.');
    client = new Stripe(key);
    return client;
}

module.exports = { getStripe };
