// Values at the API boundary have at most two decimal places. Round each
// value before adding it, both in MongoDB and during event replay. Count
// missing values separately from known zeroes in the respective reports.
const hundredths = value => Math.round((value ?? 0) * 100);
const fromHundredths = total => total / 100;
const sumHundredths = field => ({
  $sum: { $round: [{ $multiply: [{ $ifNull: [field, 0] }, 100] }, 0] },
});

module.exports = { hundredths, fromHundredths, sumHundredths };
