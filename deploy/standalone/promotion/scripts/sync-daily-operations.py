"""Send a redacted Get2Work projection to myOS. No raw order or advertising events."""
import argparse
import json
import os
from pathlib import Path
import sys
import time
import urllib.request
from urllib.parse import urlparse


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


CAMPAIGNS = ('massage_morning','massage_midday','massage_evening','fascia','spa')


def promotion_history(rows, today):
    # Optional report failures must not block the current plan verification.
    from datetime import date
    if not isinstance(rows, list) or len(rows) > 90:
        return []
    days = {}
    try:
        for row in rows:
            day = date.fromisoformat(row['day']).isoformat()
            if day in days or day >= today:
                return []
            item = {'day': day}
            if row['fast'] is None and row['standard'] is None and not any(row.get(k) for k in CAMPAIGNS):
                return []
            for key in ('fast', 'standard') + tuple(k for k in CAMPAIGNS if row.get(k)):
                if row[key] is None:
                    item[key] = None
                    continue
                clicks, spent = row[key]['clicks'], row[key]['spent']
                if not all(isinstance(series, list) and len(series) == 24 and
                           all(type(n) is int and 0 <= n <= 99_999_999 for n in series)
                           for series in (clicks, spent)):
                    return []
                if any(cost and not n for n, cost in zip(clicks, spent)):
                    return []
                item[key] = {'clicks': clicks, 'spent': spent}
                orders = row[key].get('dealOrders')
                if isinstance(orders, list) and len(orders) == 24 and all(
                        type(n) is int and 0 <= n <= 99_999_999 for n in orders):
                    item[key]['dealOrders'] = orders
            days[day] = item
    except (KeyError, TypeError, ValueError):
        return []
    return list(days.values())


def include_favorites(board, reading):
    # Get2Work versions with an older metric allowlist omit favorites from dashboard().
    # Use only the same verified observation, never a previous reading or an order.
    if reading.get('day') != board['day'] or reading.get('kind') != 'merchant-visible-v1':
        return
    for row in board['flows']:
        if row.get('id') not in ('fast', 'standard') or not row.get('partial'):
            continue
        src = reading.get(row['id'])
        if not isinstance(src, dict) or src.get('disconnected'):
            continue
        value = src.get('favorites')
        if type(value) is not int or not 0 <= value <= 999_999_999:
            continue
        metrics = row.get('metrics')
        if not isinstance(metrics, dict) or not all(k in metrics and metrics[k] == src.get(k)
                for k in ('status', 'spent', 'clicks', 'views', 'address', 'calls', 'deals')):
            continue
        metrics['favorites'] = value


def bid_catalog():
    path = Path(os.getenv('MYOS_PROMOTION_DEVICE_FILE') or Path.home()/'.config'/'myos'/'promotion.json')
    try:
        source = json.loads(path.read_text(encoding='utf-8-sig')).get('catalog', {})
        return {key: {field: source[key][field] for field in ('bids', 'premium', 'squares')}
                for key in ('standard',) + CAMPAIGNS if key in source}
    except (ValueError, OSError, KeyError, TypeError, AttributeError):
        return {}


def snapshot():
    from operations import dashboard, visible
    from hourly import history, private_read, BASE
    from promotion_plan import validate
    captured_at = time.time_ns() // 1_000_000
    reading = visible()
    board = dashboard()
    if reading == visible():
        include_favorites(board, reading)
    # Avoid plan() here. It can create or change a file during a read after 07:00.
    draft = private_read(BASE / 'plans' / (board['day'] + '.json'))
    template = None
    if draft and draft.get('day') == board['day']:
        template = validate(draft['rows'], legacy=True)
    fields = ('id', 'state', 'step', 'last', 'passed', 'issue', 'action', 'source',
              'evidence', 'prior', 'metrics', 'partial')
    hourly = history()
    ads = promotion_history(private_read(BASE / 'hours' / 'promotion.json'), board['day'])
    # Older myOS clients expect both plans on every row of ads.
    for row in ads:
        key = 'ads' if row['fast'] and row['standard'] else 'partialAds'
        hourly.setdefault(key, []).append(row)
    # Missing campaigns are deliberately not carried over from the previous read.
    campaigns = {}
    if reading.get('day') == board['day'] and reading == visible():
        for key in CAMPAIGNS:
            item = reading.get(key)
            if isinstance(item,dict) and not item.get('disconnected'):
                campaigns[key] = {k:item[k] for k in ('observed','status','spent','clicks','views','budget',
                    'address','calls','deals','favorites','parts','dealOrders') if k in item}
    return dict(catalog=bid_catalog(), campaigns=campaigns, day=board['day'], capturedAt=captured_at, hourly=hourly, template=template,
                flows=[{k: row[k] for k in fields if k in row} for row in board['flows'] if row['id'] in ('fast','standard')])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('get2work', type=Path, help='Get2Work project directory')
    parser.add_argument('--origin', required=True, help='myOS origin, with no path')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--background', action='store_true',
                      help='Run scheduled and manual read-only checks without an open myOS page')
    mode.add_argument('--watch', action='store_true', help='Serve explicit myOS verification requests')
    mode.add_argument('--refresh', action='store_true', help='Refresh existing merchant observations first')
    args = parser.parse_args()
    target = urlparse(args.origin)
    if (target.path or target.params or target.query or target.fragment or target.username
            or not (args.origin in ('https://happyspa.studio', 'https://heisderek.com')
                    or target.scheme == 'http' and target.hostname == '127.0.0.1')):
        parser.error('Use the myOS origin or an explicit local loopback port')
    token = os.environ.pop('MYOS_PROMOTION_SYNC_TOKEN', '')
    if len(token) < 32:
        parser.error('Missing MYOS_PROMOTION_SYNC_TOKEN')
    # Isolate the process before loading Get2Work. Its default reader accesses
    # orders and its default snapshot contains both bookings and promotions.
    scripts = args.get2work.resolve(strict=True) / 'scripts'
    sys.path.append(str(scripts))
    import operations
    operations.PRIVATE = operations.PRIVATE.parent / 'myos-promotion'
    operations.SPECS = {k: operations.SPECS[k] for k in ('fast', 'standard')}
    def send(payload, task='', request_id=None):
        headers = {'User-Agent': 'HappySpa-Get2Work/1.0', 'Content-Type': 'application/json',
                   'Authorization': 'Bearer ' + token}
        if request_id:
            headers['X-Verification-Id'] = request_id
        url = args.origin + '/workbench/api/promotion/sync' + ('?task=' + task if task else '')
        request = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False,
                                         allow_nan=False).encode(), headers=headers)
        with urllib.request.build_opener(NoRedirect).open(request, timeout=20) as res:
            return json.load(res)

    def publish(request_id=None):
        payload = snapshot()
        if send(payload, request_id=request_id).get('day') != payload['day']:
            raise RuntimeError('myOS did not confirm the business date')
        print('myOS', payload['day'], 'synced', flush=True)

    if args.background or args.watch or args.refresh:
        from urllib.parse import quote
        import sync_operations
        reader = Path(__file__).resolve().with_name('promotion-reader.mjs')
        sync_operations.AGENT = reader.as_uri() + '?hourly=' + quote((scripts / 'hourly.mjs').as_uri(), safe='')
        pull = sync_operations.pull
    if args.watch or args.background:
        # myOS keeps the next deadline across process restarts. A poll is also
        # a claim, so scheduled and manual work share one exclusive lease.
        action = 'poll' if args.background else 'claim'
        while True:
            request_id = None
            try:
                job = send({}, action)
                request_id = job['requestId']
                if request_id:
                    print(time.strftime('%Y-%m-%d %H:%M:%S'), job.get('trigger', 'manual'),
                          'verification started', flush=True)
                    if not {'fast', 'standard'}.issubset(pull()):
                        raise RuntimeError('Incomplete observation')
                    publish(request_id)
                    print(time.strftime('%Y-%m-%d %H:%M:%S'), 'verification completed', flush=True)
            except Exception as exc:
                print('Verification unavailable:', type(exc).__name__, file=sys.stderr)
                if request_id:
                    try:
                        send({}, 'failed', request_id)
                    except Exception:
                        pass  # The server also expires abandoned requests.
                time.sleep(10)
            time.sleep(5)
    if args.refresh:
        pull()
    publish()


if __name__ == '__main__':
    main()
