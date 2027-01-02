# What happened next: how moments are scored

What `server/internal/outcome` works out, and why. It is given moments, such as the firings of an alert, and the daily bars of their symbols, and says what the price did
afterwards and whether that is more than usual. It knows nothing of alerts, so that other things can be scored by the same rules. The report on
alerts uses it (`server/internal/alerts/outcomes.go`, `GET /api/alerts/report` in [API.md](API.md)).

## One moment

- **The move** is the close so many days of the market later ÷ the price at the moment − 1. Day 0 is the day whose session had begun last: one during a session or
  after it belongs to that day, one before the opening to the day before.
- **A day** lasts from the opening to the close of the regular hours, whatever time the source stamps its bar with; that of a future from 18:00 to 17:00 in New York, that of a coin from midnight to midnight UTC.
  A week is five days of a market that closes and seven of one that is always open, a month 21 and 30.
- **The price** is the one of then. It is turned into today's shares for each split whose day began after the moment. A price more than 1.3 times the high of its day, or less
  than the low ÷ 1.3, is not scored (`price`): it and the bars are probably not of the same shares. A smaller split that nobody knows of is not noticed.
- **Usual moves** are those over as many days that began on the 250 days before and were over before day 0 began. Nothing later is used. With fewer than 60 of
  them, or when the last day was over more than 14 days before the moment, it is not scored (`no_days`).
- **The time of day** counts. A moment at the opening has the rest of that day in its move, and would seem to be followed by more than one at the close. So each usual
  move is counted twice, from the open and from the close of its first day, with weights that add up to one: the share of the session that was left at the moment, and the share that was over.
- **The rank** is the share of usual moves whose size was smaller; those of the same size count half. Up and down are the same here. It is 0.5 on average for moments picked at random.
- While the last day is not over the moment is `pending`. One of the same symbol that comes while the one before it is still being measured is an `overlap` and does not count.

The bars should be adjusted for splits alone: with dividends in them, the price of then does not fit to those of its day.

## All together

- Moments of several symbols often are one event: a bad day makes half a list fire. What begins before the first of a group is over belongs to that group, and the
  group counts once, with the mean of its ranks.
- **`stands_out`**: the mean rank of the groups is above 0.5 + 1.645 ÷ √(12 × groups). By chance alone that happens one time in twenty, so of twenty alerts that mean nothing
  one will stand out all the same.
- **`no_different`**: it is not. That does not prove that there is nothing. **`too_early`**: there are fewer than 10 groups.
- The other figures are the number of moves that were up and the median size of the moves; and for the usual ones the share that was up, the median size and the two quarters, each worked out for
  every moment and then averaged. They do not decide anything.

To stand out is no advice to trade: restless days tend to follow restless days, and an alert that fires on them is followed by larger moves without knowing more.

## Check

`check/reference.py` works out three made-up cases (a share with two splits, a coin, a list of four shares) in another way: with fractions, and every mark looks through all
days one by one. It needs only Python. `go test ./internal/outcome -run Reference -v` compares; the largest difference is 7·10⁻¹⁶. Another test picks moments at
random on made-up prices, at the opening, at the close and at any time: the mean rank is within 0.02 of 0.5 for each.
