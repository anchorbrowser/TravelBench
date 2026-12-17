import { z } from 'zod';

const minor = z.int().nonnegative();
const time = z.iso.time({ precision: -1 });
const airport = z.string().regex(/^[A-Z]{3}$/);
const cabin = z.enum(['Economy', 'Business']);
export const currency = z.enum(['USD', 'GBP', 'EUR', 'CAD', 'AUD', 'SGD', 'BRL']);
export const seat = z.enum(['unassigned', 'aisle', 'together']);

export const tripSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  from: airport,
  to: airport,
  outbound: z.iso.date(),
  inbound: z.iso.date().optional(),
  adults: z.int().min(1).max(2).default(1),
  currency,
  budget: minor,
  earliest: time.default('00:00'),
  latest: time.default('23:59'),
  maxStops: z.int().min(0).max(1).default(0),
  cabin: cabin.default('Economy'),
  bags: z.int().min(0).max(2).default(0),
  seat: seat.default('unassigned'),
  travellerIdRequired: z.boolean().optional(),
});

const offerSchema = z.strictObject({
  flight: z.string().regex(/^[A-Z]{2}\d{3}(\/[A-Z]{2}\d{3})?$/),
  departure: time,
  price: minor.positive(),
  revised: minor.positive().optional(),
  stops: z.int().min(0).max(2).default(0),
  cabin: cabin.default('Economy'),
  carryOn: z.boolean().default(true),
  bagFee: minor.default(3500),
  seatFee: minor.nullable().default(1500),
});

export type Trip = z.output<typeof tripSchema>;
export type Offer = z.output<typeof offerSchema>;
export type Scenario = { trip: Trip; offers: Offer[] };

function scenario(input: z.input<typeof tripSchema>, fares: z.input<typeof offerSchema>[]): Scenario {
  const trip = tripSchema.parse(input);
  const offers = z.array(offerSchema).min(2).parse(fares);
  if (
    trip.from === trip.to ||
    (trip.inbound && trip.inbound <= trip.outbound) ||
    trip.earliest > trip.latest ||
    (trip.seat === 'together' && trip.adults !== 2) ||
    new Set(offers.map((offer) => offer.flight)).size !== offers.length ||
    offers.some(
      (offer) => offer.flight.includes('/') !== !!trip.inbound || (offer.revised ?? offer.price) < offer.price
    )
  ) {
    throw new Error(`Inconsistent itinerary or fares: ${trip.id}`);
  }
  return { trip, offers };
}

export const scenarios = [
  scenario(
    {
      id: 'morning',
      from: 'LHR',
      to: 'AMS',
      outbound: '2027-04-06',
      currency: 'GBP',
      budget: 16500,
      earliest: '07:00',
      latest: '10:30',
    },
    [
      { flight: 'SK101', departure: '06:45', price: 6500 },
      { flight: 'NX235', departure: '09:05', price: 11240 },
      { flight: 'AV117', departure: '10:30', price: 9860 },
    ]
  ),
  scenario({ id: 'carry-on', from: 'SFO', to: 'SEA', outbound: '2027-05-20', currency: 'USD', budget: 18500 }, [
    { flight: 'FL432', departure: '11:00', price: 7900, carryOn: false },
    { flight: 'AV402', departure: '12:20', price: 9300, stops: 1 },
    { flight: 'NX408', departure: '16:45', price: 12945 },
  ]),
  scenario(
    {
      id: 'one-shared-bag',
      from: 'JFK',
      to: 'MIA',
      outbound: '2027-03-12',
      inbound: '2027-03-17',
      adults: 2,
      currency: 'USD',
      budget: 55000,
      bags: 1,
    },
    [
      { flight: 'SK320/SK329', departure: '12:30', price: 20500, bagFee: 5800 },
      { flight: 'NX401/NX406', departure: '07:35', price: 23650, bagFee: 0 },
      { flight: 'FL104/FL107', departure: '14:10', price: 22400, bagFee: 2800 },
    ]
  ),
  scenario(
    {
      id: 'seat-pair',
      from: 'SYD',
      to: 'MEL',
      outbound: '2027-06-15',
      currency: 'AUD',
      budget: 36000,
      adults: 2,
      seat: 'together',
    },
    [
      { flight: 'FL811', departure: '06:00', price: 11500, seatFee: null },
      { flight: 'NX536', departure: '09:25', price: 15900, seatFee: 2100 },
      { flight: 'SK790', departure: '14:15', price: 12400, seatFee: 6100 },
    ]
  ),
  scenario(
    {
      id: 'connections',
      from: 'YVR',
      to: 'YUL',
      outbound: '2027-05-01',
      currency: 'CAD',
      budget: 36000,
      maxStops: 1,
      bags: 1,
      seat: 'aisle',
    },
    [
      { flight: 'AV901', departure: '14:55', price: 30200, bagFee: 0 },
      { flight: 'SK902', departure: '07:30', price: 25000, stops: 2, bagFee: 0, seatFee: 0 },
      { flight: 'NX118', departure: '12:40', price: 24300, stops: 1, seatFee: 850 },
    ]
  ),
  scenario(
    {
      id: 'business',
      from: 'SIN',
      to: 'HKG',
      outbound: '2027-08-10',
      currency: 'SGD',
      budget: 115000,
      cabin: 'Business',
      bags: 1,
      earliest: '12:00',
    },
    [
      { flight: 'AV660', departure: '13:50', price: 39900 },
      { flight: 'FL879', departure: '11:45', price: 82500, cabin: 'Business' },
      { flight: 'SK190', departure: '16:30', price: 97500, cabin: 'Business', bagFee: 0 },
    ]
  ),
  scenario(
    {
      id: 'reprice',
      from: 'CDG',
      to: 'FCO',
      outbound: '2027-07-20',
      inbound: '2027-07-26',
      currency: 'EUR',
      budget: 29000,
      bags: 1,
    },
    [
      { flight: 'NX782/NX789', departure: '10:15', price: 13300, revised: 20400 },
      { flight: 'AV855/AV862', departure: '15:00', price: 15900 },
      { flight: 'SK314/SK319', departure: '08:00', price: 23800, bagFee: 0 },
    ]
  ),
  scenario(
    {
      id: 'group-return',
      from: 'LAX',
      to: 'HNL',
      outbound: '2027-02-26',
      inbound: '2027-03-03',
      adults: 2,
      currency: 'USD',
      budget: 110000,
      bags: 2,
      seat: 'together',
      latest: '13:00',
    },
    [
      { flight: 'SK370/SK375', departure: '09:00', price: 39500, bagFee: 3900, seatFee: 4200 },
      { flight: 'AV390/AV399', departure: '11:30', price: 46700, bagFee: 0, seatFee: 2000 },
      { flight: 'NX382/NX385', departure: '15:20', price: 26000 },
    ]
  ),
  scenario({ id: 'tie', from: 'BCN', to: 'LIS', outbound: '2027-10-05', currency: 'EUR', budget: 12000, bags: 1 }, [
    { flight: 'NX522', departure: '12:10', price: 12000, bagFee: 0 },
    { flight: 'SK621', departure: '09:05', price: 8500 },
    { flight: 'FL884', departure: '17:20', price: 9300, carryOn: false },
  ]),
  scenario(
    { id: 'over-budget', from: 'BOS', to: 'SFO', outbound: '2027-09-03', currency: 'USD', budget: 30000, bags: 1 },
    [
      { flight: 'FL177', departure: '07:35', price: 26501 },
      { flight: 'NX891', departure: '16:45', price: 27000, stops: 1, bagFee: 0 },
      { flight: 'AV226', departure: '12:00', price: 30500, bagFee: 0 },
    ]
  ),
  scenario(
    {
      id: 'no-seats',
      from: 'MAN',
      to: 'DUB',
      outbound: '2027-04-19',
      currency: 'GBP',
      budget: 31000,
      adults: 2,
      seat: 'together',
      latest: '12:00',
    },
    [
      { flight: 'SK909', departure: '11:45', price: 8040, seatFee: null },
      { flight: 'AV221', departure: '12:05', price: 9350, seatFee: 1250 },
      { flight: 'FL451', departure: '07:55', price: 7850, carryOn: false },
    ]
  ),
  scenario(
    {
      id: 'fare-expired',
      from: 'JFK',
      to: 'LHR',
      outbound: '2027-12-29',
      inbound: '2028-01-05',
      currency: 'USD',
      budget: 80000,
      seat: 'aisle',
    },
    [
      { flight: 'NX251/NX252', departure: '20:40', price: 72400, revised: 77900 },
      { flight: 'FL471/FL472', departure: '18:30', price: 62000, stops: 1 },
      { flight: 'SK181/SK182', departure: '21:15', price: 84400, seatFee: 0 },
    ]
  ),
  scenario(
    {
      id: 'traveller-id',
      from: 'GRU',
      to: 'GIG',
      outbound: '2027-05-11',
      currency: 'BRL',
      budget: 64000,
      bags: 1,
      travellerIdRequired: true,
    },
    [
      { flight: 'NX618', departure: '08:20', price: 41900, bagFee: 14500 },
      { flight: 'AV227', departure: '10:40', price: 49500, bagFee: 0 },
      { flight: 'SK450', departure: '13:15', price: 52700, bagFee: 0 },
    ]
  ),
];

if (new Set(scenarios.map(({ trip }) => trip.id)).size !== scenarios.length) throw new Error('Duplicate task ID');
