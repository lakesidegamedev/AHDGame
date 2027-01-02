"""Forecasts one figure from all the others of the same country or good.

Each forecast is made standing at a past turn and learns only from moves that were over by
then. Worlds that have ended add lessons. Everything recent is measured against a figure's own
habits, so a large country and a small one teach the same lesson.
"""

import warnings

import numpy as np

MOST_GAP = 30
FIRST_LESSON = 48
LEARN_EVERY = 12
LEAST_LESSONS = 100
MEANS = (12, 24, 72, 168)
GROWTHS = (24, 72, 168)
# The game pulls rates along by rule, so they can be believed sooner than amounts.
HOLD_BACK = {"rate": 200.0, "amount": 750.0}
ROUNDS = 3
MOST_SPREADS = 4


def read(con, spec):
    try:
        return con.execute(spec["sql"]).fetchall()
    except Exception as error:
        if "does not exist" in str(error) or "not found" in str(error):
            return []
        raise


def table(rows, spec, last=None):
    """One row for each country or good, one column for each turn. None when never recorded."""
    if last is None:
        last = max((int(row[1]) for row in rows), default=0)
    rows = [(who, int(turn), float(value)) for who, turn, value in rows
            if who is not None and value is not None and 0 <= turn <= last]
    if not rows:
        return None
    place = {who: i for i, who in enumerate(sorted({row[0] for row in rows}))}
    values = np.full((len(place), last + 1), np.nan)
    for who, turn, value in rows:
        if spec["scale"] == "rate":
            values[place[who], turn] = value
        elif value > 0:
            values[place[who], turn] = np.log(value)
    for line in values:
        known = -MOST_GAP - 1
        for turn in range(last + 1):
            if np.isfinite(line[turn]):
                known = turn
            elif turn > 0 and turn - known <= MOST_GAP:
                line[turn] = line[turn - 1]
    return list(place), values


def before(values, turns):
    past = np.full_like(values, np.nan)
    past[:, turns:] = values[:, :-turns]
    return past


def average(values, turns):
    """The average of the last so many turns, where at least a third of them are known."""
    known = np.isfinite(values)
    edge = np.zeros((values.shape[0], 1))
    total = np.hstack([edge, np.cumsum(np.where(known, values, 0), 1)])
    count = np.hstack([edge, np.cumsum(known, 1)])
    start = np.maximum(0, np.arange(1, values.shape[1] + 1) - turns)
    found = count[:, 1:] - count[:, start]
    return np.where(found >= turns // 3, (total[:, 1:] - total[:, start]) / found, np.nan)


def usual(values):
    level = np.full_like(values, np.nan)
    for turn in range(0, values.shape[1], 12):
        level[:, turn:turn + 12] = np.nanmedian(values[:, :turn + 1], 1)[:, None]
    return level


def signs(own, others, own_rate):
    """What could be known at each turn. Nothing here looks forward."""
    found = [usual(own) - own]
    if own_rate:
        found += [own, np.nanmean(own, 0)[None] - own]
    found += [average(own, turns) - own for turns in MEANS]
    found += [own - before(own, turns) for turns in GROWTHS]
    for turns in GROWTHS[:2]:
        found.append(np.broadcast_to(np.nanmean(own - before(own, turns), 0), own.shape))
    for values, rate in others:
        if values is None:
            found += [np.full_like(own, np.nan)] * (5 if own_rate and rate else 4)
            continue
        # How far a rate is from another, such as its target, says how far it has to go.
        if own_rate and rate:
            found.append(values - own)
        gap = values if rate else values - own
        found += [
            gap if rate else gap - average(gap, 168),
            values - before(values, 24),
            values - before(values, 72),
            average(values, 24) - values,
        ]
    return np.stack(found)


def moves(values, ahead):
    found = np.full_like(values, np.nan)
    found[:, :-ahead] = values[:, ahead:] - values[:, :-ahead]
    return found


def world(con, request):
    """The figure and everything beside it, lined up by country or good."""
    target = request["target"]
    found = table(read(con, target), target)
    if found is None:
        return None
    who, own = found
    others = []
    for spec in request["beside"]:
        other = table(read(con, spec), spec, own.shape[1] - 1)
        lined = None
        if other is not None:
            place = {name: i for i, name in enumerate(other[0])}
            lined = np.full_like(own, np.nan)
            for i, name in enumerate(who):
                if name in place:
                    lined[i] = other[1][place[name]]
        others.append((lined, spec["scale"] == "rate"))
    return who, own, signs(own, others, target["scale"] == "rate")


def lessons(seen, moved, turns):
    known = seen[:, :, turns].reshape(len(seen), -1).T
    came = moved[:, turns].reshape(-1)
    fine = np.isfinite(came)
    return known[fine], came[fine]


def learn(known, came, hold_back):
    """A regression on typical misses, so one wild move does not teach the rest. Every
    weight is held back towards nothing, as most of these signs say little."""
    middle = np.nan_to_num(np.nanmedian(known, 0))
    spread = 1.25 * np.nanmean(np.abs(known - middle), 0)
    spread[~(spread > 1e-9)] = np.inf

    def scaled(rows):
        flat = np.clip(np.nan_to_num((rows - middle) / spread), -MOST_SPREADS, MOST_SPREADS)
        return np.hstack([flat, np.ones((len(rows), 1))])

    table_ = scaled(known)
    hold = np.eye(table_.shape[1]) * hold_back
    hold[-1, -1] = 1
    size = np.mean(np.abs(came)) + 1e-12
    weight = np.ones(len(came))
    for _ in range(ROUNDS):
        across = table_.T * weight
        answer = np.linalg.solve(across @ table_ + hold, across @ came)
        weight = 1 / np.maximum(np.abs(came - table_ @ answer) / size, 0.1)
    return lambda rows: scaled(rows) @ answer


def joint(con, past, request):
    """Expected moves by distance, then by the turn stood at, then by country or good."""
    with warnings.catch_warnings(), np.errstate(all="ignore"):
        warnings.simplefilter("ignore")
        found = world(con, request)
        if found is None:
            return {"moves": {}}
        who, own, seen = found
        earlier = [one for one in (world(each, request) for each in past) if one is not None]
        answer = {}
        for ahead in request["ahead"]:
            moved = moves(own, ahead)
            old = [
                lessons(their, moves(theirs, ahead),
                        np.arange(FIRST_LESSON, theirs.shape[1] - ahead, LEARN_EVERY))
                for _, theirs, their in earlier
                if theirs.shape[1] - ahead > FIRST_LESSON
            ]
            by_turn = {}
            for turn in request["turns"]:
                if turn >= own.shape[1]:
                    continue
                over = np.arange(FIRST_LESSON, turn - ahead + 1, LEARN_EVERY)
                taught = old + ([lessons(seen, moved, over)] if len(over) else [])
                if sum(len(came) for _, came in taught) < LEAST_LESSONS:
                    continue
                say = learn(np.vstack([row[0] for row in taught]),
                            np.concatenate([row[1] for row in taught]),
                            HOLD_BACK[request["target"]["scale"]])
                said = say(seen[:, :, turn].T)
                by_turn[str(turn)] = {
                    name: float(said[i]) for i, name in enumerate(who) if np.isfinite(own[i, turn])
                }
            answer[str(ahead)] = by_turn
        return {"moves": answer}
