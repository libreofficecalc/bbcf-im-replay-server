from flask import Flask, request, jsonify

from credentials.config import Config
import io
import hashlib
import os
from datetime import datetime, timedelta, timezone
from flask_sqlalchemy import SQLAlchemy
import sqlalchemy
import mariadb
from models import ReplayOrm
from api_v2 import api_v2, record_summaries
from replay_header import parse_header, match_time
from models import HEADER_COLUMNS
import im_version
from web import web
from sqlalchemy.exc import SQLAlchemyError
from flask_limiter import Limiter
from flask import abort, Response, send_file
from flask_limiter.util import get_remote_address
from pathlib import Path
import gzip
import re
import time


app = Flask(__name__)
app.config.from_object(Config)
db = SQLAlchemy(app)

def client_address():
    """The visitor, for the rate limits. The website's calls arrive through the frontend on this same
    machine (frontend/website.py), which names the visitor in X-Forwarded-For; that header is believed
    only from this machine, so nobody can pick their own key from outside."""
    addr = get_remote_address()
    if addr in ("127.0.0.1", "::1"):
        fwd = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        if fwd:
            return fwd
    return addr


limiter = Limiter(
    key_func=client_address,
    default_limits=["30 per minute"], 
    storage_uri="memory://"
)
limiter.init_app(app)
app.register_blueprint(api_v2)
app.register_blueprint(web)
limiter.exempt(web)   # the website's own files (36 portraits, CSS, JS): only its /api/v2 calls count
from stats import stats
app.register_blueprint(stats)
from steam_profiles import steam
app.register_blueprint(steam)
app.register_blueprint(im_version.im_versions)


@app.before_request
def api_clock():
    if request.path.startswith("/api/v2/"):
        request.environ["api_started"] = time.perf_counter()


@app.after_request
def api_cache(resp):
    """GET answers of /api/v2 without their own Cache-Control: a replay search may be reused for a
    minute (new uploads keep coming), everything else (players, profiles, leaderboards) for five.
    Going back, reopening a page or a second tab then costs the database nothing.
    Server-Timing: how long the server took (the browser's network panel shows it per call)."""
    if request.method == "GET" and resp.status_code == 200 and request.path.startswith("/api/v2/") \
            and "Cache-Control" not in resp.headers:
        resp.headers["Cache-Control"] = "public, max-age=%d" % (60 if request.path.startswith("/api/v2/replays") else 300)
    started = request.environ.get("api_started")
    if started is not None:
        resp.headers["Server-Timing"] = "app;dur=%.1f" % ((time.perf_counter() - started) * 1000)
    return resp
limiter.limit("120 per minute")(steam)   # a page asks for its players' names and avatars, then the ones still pending




def fsave_data(data, fname,compress=True):

        #file_path = os.path.join(app.config['UPLOAD_FOLDER'], fname)
        if not compress:
                file_path = os.path.join(app.config['UPLOAD_FOLDER'], fname)
                with open(file_path, 'wb') as f:
                        f.write(data)
        else:
              fname = fname + ".gz"
              file_path = os.path.join(app.config['UPLOAD_FOLDER'], fname)
              with gzip.open(file_path,'wb') as f:
                    f.write(data)
        print('File uploaded sucessfully as {}'.format(fname))
        return file_path

def get_hashed_filename(data):
        
        bytes_metadata = {}
        bytes_metadata['date1'] = data[0x38: 0x38+ 0x18]
        bytes_metadata['winner'] = data[0x98:0x98+0x4][0]
        bytes_metadata['p1_name'] = data[0xa4:0xa4+0x24]
        bytes_metadata['p2_name'] = data[0x16E: 0x16E + 0x24]
        bytes_metadata['p1_toon'] = data[0x230 : 0x230 + 0x4]
        bytes_metadata['p2_toon'] = data[0x234 : 0x234 + 0x4]
        bytes_metadata['recorder'] = data[0x240 : 0x240 + 0x24]
        bytes_metadata['p1_steamid64'] = data[0x9C: 0x9C + 0x8]
        bytes_metadata['p2_steamid64'] = data[0x166: 0x166 + 0x8]
        bytes_metadata['recorder_steamid64'] = data[0x238: 0x238 + 0x8]
        bytes_metadata['replay_inputs'] = data[0x8d0: 0x8d0 + 0xF730]

        """this will ensure that the hash will only use the parts that are the same for all players
        avoiding two replays of the same match to have different hashes due to differente recorder, timezone, etc"""
        bytes_to_hash = (bytes_metadata['p1_toon'] + bytes_metadata['p2_toon'] 
                                + bytes_metadata[ 'p1_steamid64'] + bytes_metadata['p2_steamid64'] 
                                + bytes_metadata['replay_inputs'])
        md5 = hashlib.md5(bytes_to_hash).hexdigest()[:25]
        md5_filename = md5 + '.dat'
        #print(md5_filename)
        return md5_filename

def parse_replay_metadata(data,fname):
        replay_metadata = {}
        replay_metadata['date1'] = data[0x38: 0x38+ 0x18].decode('utf-8')
        replay_metadata['winner'] = data[0x98:0x98+0x4][0]
        replay_metadata['p1_name'] = data[0xa4:0xa4+0x24].decode('utf-16').split('\x00')[0]
        replay_metadata['p2_name'] = data[0x16E: 0x16E + 0x24].decode('utf-16').split('\x00')[0]
        replay_metadata['p1_toon'] = data[0x230 : 0x230 + 0x4][0]
        replay_metadata['p2_toon'] = data[0x234 : 0x234 + 0x4][0]
        replay_metadata['recorder'] = data[0x240 : 0x240 + 0x24].decode('utf-16').split('\x00')[0]
        replay_metadata['date1'] = datetime.strptime(replay_metadata['date1'], "%a %b %d %H:%M:%S %Y")
        replay_metadata['p1_steamid64'] = int.from_bytes(data[0x9C: 0x9C + 0x8], byteorder='little')
        replay_metadata['p2_steamid64'] = int.from_bytes(data[0x166: 0x166 + 0x8], byteorder='little')
        replay_metadata['recorder_steamid64'] = int.from_bytes(data[0x238: 0x238 + 0x8], byteorder='little')
        # ranked levels as the game shows them (the file stores level - 1; 0 = no level, a third of
        # all replays, kept as NULL). The highest rank is 40 (Ruler); anything above is a corrupt or
        # edited file (175 of 1.46 M), also NULL.
        for side, at in (('p1_level', 0x314), ('p2_level', 0x318)):
                raw = int.from_bytes(data[at: at + 0x4], byteorder='little')
                replay_metadata[side] = raw + 1 if 0 < raw < 40 else None
        replay_metadata['filename'] = fname
        # stage, colours, match rules and rounds from the header (migrations/009): never fails
        # an upload, a value it cannot trust stays NULL
        try:
                replay_metadata.update(parse_header(data))
                replay_metadata['exact_utc'], replay_metadata['exact_tz'] = match_time(data)
        except Exception as e:
                print('header not parsed:', e)
                
        print(replay_metadata)
        return replay_metadata

from sqlalchemy import text
import math

# Match times in UTC (migrations/006_utc_times.sql). The replay file has the recorder's wall clock
# and no time zone; the upload time is the server's UTC clock. A replay sent right after its match
# (what the mod's uploader does) gives the recorder's offset: clock - upload, rounded UP to 15
# minutes because the upload always comes a little after the match. Replays sent long after their
# match (old ones in bulk) take the recorder's last known offset; with none, the time stays the
# recorder's clock and recorder_tz stays NULL.
TZ_LOWEST, TZ_HIGHEST = -12 * 60, 14 * 60   # minutes east of UTC
TZ_KEEP_WINDOW = 45                          # a known offset still explains an upload this many minutes late

def utc_match_time(clock, uploaded, recorder):
        """(match time in UTC or the clock as is, offset in minutes or None)"""
        diff = (clock - uploaded).total_seconds() / 60.0
        known = None
        if recorder:
                row = db.session.execute(text("SELECT tz FROM recorder_tz WHERE recorder_steamid64 = :r"), {"r": recorder}).first()
                known = int(row[0]) if row else None
        tz = None
        if TZ_LOWEST - 15 <= diff <= TZ_HIGHEST:
                if known is not None and 0 <= known - diff <= TZ_KEEP_WINDOW:
                        tz = known
                else:
                        tz = int(math.ceil(diff / 15.0) * 15)
                        tz = max(TZ_LOWEST, min(TZ_HIGHEST, tz))
                        if recorder and tz != known:   # first seen, or the clocks changed (summer time)
                                db.session.execute(text("INSERT INTO recorder_tz (recorder_steamid64, tz, updated) VALUES (:r, :t, :u) "
                                                        "ON DUPLICATE KEY UPDATE tz = :t, updated = :u"), {"r": recorder, "t": tz, "u": uploaded})
        elif known is not None:
                tz = known
        if tz is None:
                return clock, None
        return clock - timedelta(minutes=tz), tz

def db_insert(replay_metadata):
        with app.app_context():
#                db.reflect()
                #                db.session.execute(text('show tables'))
#                print(db.session.execute(text('SELECT * from replay_metadata')).mappings().all())
 #               print(db.metadata.tables)
                #                print(db.metadata.tables.keys())
  #              print(db.metadata)
#                class ReplayMetadataORM(db.Model):
#                        __table__ = db.metadata.tables['replay_metadata']
                try:
#                        new_row = ReplayOrm(date_='2022-01-01', player_one = 't', filename = 'f2342werwer')
                        uploaded = datetime.now(timezone.utc).replace(tzinfo=None)
                        clock = replay_metadata['date1']
                        # the file says the match's UTC time and the recorder's offset itself
                        # (replay_header.match_time, true of every replay checked); the estimate
                        # from the upload time is only for a file whose two stamps disagree
                        utc, tz = replay_metadata.get('exact_utc'), replay_metadata.get('exact_tz')
                        if utc is None or tz is None:
                                try:
                                        utc, tz = utc_match_time(clock, uploaded, replay_metadata['recorder_steamid64'])
                                except Exception as e:   # never lose an upload over the time zone
                                        print("utc_match_time:", e)
                                        utc, tz = clock, None
                        replay_metadata['date1'] = utc   # the summaries (months, last played) count UTC too
                        replay_metadata['recorder_tz'] = tz   # None: date1 is the recorder's clock (no hour of the day for profiles)
                        new_row = ReplayOrm(
                                datetime_ = utc,
                                datetime_recorder = clock,
                                recorder_tz = tz,
                                winner = replay_metadata['winner'],
                                p1 = replay_metadata['p1_name'],
                                p2 = replay_metadata['p2_name'],
                                p1_toon = replay_metadata['p1_toon'],
                                p2_toon = replay_metadata['p2_toon'],
                                recorder = replay_metadata['recorder'],
                                filename = replay_metadata['filename'],
                                p1_steamid64 = replay_metadata['p1_steamid64'],
                                p2_steamid64 = replay_metadata['p2_steamid64'],
                                recorder_steamid64 = replay_metadata['recorder_steamid64'],
                                p1_level = replay_metadata['p1_level'],
                                p2_level = replay_metadata['p2_level'],
                                upload_datetime_ = uploaded,
                                im_version = replay_metadata.get('im_version'),
                                **{k: replay_metadata.get(k) for k in HEADER_COLUMNS}
                                )
                        db.session.add(new_row)
                        db.session.commit()
                        # API v2 summaries (players, names, characters); an upload never fails because of them
                        try:
                                conn = get_db_connection()
                                try:
                                        # one transaction: one disk flush instead of six
                                        conn.autocommit = False
                                        for attempt in range(3):
                                                try:
                                                        record_summaries(conn.cursor(), replay_metadata)
                                                        im_version.record(conn.cursor(), replay_metadata.get('im_version'), uploaded)
                                                        conn.commit()
                                                        break
                                                except mariadb.Error as e:
                                                        conn.rollback()
                                                        if 'Deadlock' not in str(e) or attempt == 2:
                                                                raise
                                finally:
                                        conn.close()
                        except Exception as e:
                                print('summaries not updated:', e)
                        return True
                except SQLAlchemyError as e :
                        #print(e)
                        db.session.rollback()
                        return False
#                print(db.session.execute(text('SELECT * from replay_metadata')).mappings().all())
        
        return False

@app.route('/upload', methods=['POST'])
def upload_file():
        data = request.data
#        db_insert()
        print(request.headers)
        fname = get_hashed_filename(data)
#        md5 = fsave_data(data)
        replay_metadata = parse_replay_metadata(data,fname)
        # the mod version that recorded it (9.0 on, a header: the body is the same for every
        # server); anything implausible is stored as no version, never fails the upload
        replay_metadata['im_version'] = im_version.parse(request.headers.get(im_version.HEADER))
        #This is like this currently cause the hook currently triggers twice(?) per match per player, the first trigger is invalid, so I need the second one to work
        #db_insert(replay_metadata)
        if db_insert(replay_metadata):
                #prob should move this inside db_insert so that if the write fails rolls back the insert too, idk how it would prevent the check for duplicate primary keys before writing tho 
                fsave_data(data, replay_metadata['filename'] )
        
        return jsonify({'message': 'success'}), 200




def get_db_connection():
    return mariadb.connect(
        host=Config.DB_HOST,
        port=getattr(Config, 'DB_PORT', 3306),
        user=Config.DB_USER,
        password=Config.DB_PASSWORD,
        database= Config.DATABASE,
        # a read must not leave a transaction open: it would hold the table's metadata lock
        autocommit=True
    )







# /get_replays answers as it always did: datetime_ is the recorder's own clock. Since migrations/006
# the column holds the match time in UTC and the clock is kept in datetime_recorder (NULL for rows
# still on the clock); the sites that read this route keep the values they already stored.
OLD_TIME = "COALESCE(datetime_recorder, datetime_)"

def build_query_conditions():
    filters = []
    values = []
    COLUMNS = ['recorder', 'winner', 'filename',
    'datetime_', 'upload_datetime_',
    'p1_toon' , 'p2_toon',
    'p1_steamid64', 'p2_steamid64',
    'recorder_steamid64']

    
    for column in COLUMNS:
        if column in request.args:
            filters.append(f"{OLD_TIME if column == 'datetime_' else column} = ?")
            values.append(request.args[column])

    #p1 and p2 are interchangeable
    player_x = request.args.get('player_x')
    player_y = request.args.get('player_y')

    if player_x and player_y:
        filters.append("((p1 LIKE ? AND p2 LIKE ?) OR (p1 LIKE ? AND p2 LIKE ?))")
        values.extend([f"%{player_x}%", f"%{player_y}%", f"%{player_y}%", f"%{player_x}%"])
    elif player_x:
        filters.append("(p1 LIKE ? OR p2 LIKE ?)")
        values.extend([f"%{player_x}%", f"%{player_x}%"])
    elif player_y:
        filters.append("(p1 LIKE ? OR p2 LIKE ?)")
        values.extend([f"%{player_y}%", f"%{player_y}%"])

    where_clause = f"WHERE {' AND '.join(filters)}" if filters else ""
    return where_clause, values

def get_pagination_params():
    page = int(request.args.get('page', 1))
    page_size = min(int(request.args.get('page_size', 100)), 100)
    offset = (page - 1) * page_size
    return page, page_size, offset

@app.route('/get_replays', methods=['GET'])
def get_replays():
    conn = get_db_connection()
    try:
        return query_replays(conn)
    finally:
        conn.close()   # also when the query fails (a leaked connection kept its transaction open)


def query_replays(conn):
    cursor = conn.cursor()

    where_clause, query_params = build_query_conditions()
    page, page_size, offset = get_pagination_params()


    query = f"""
        SELECT filename, {OLD_TIME} AS datetime_, upload_datetime_, p1, p1_toon, p2, p2_toon, recorder, winner,
               p1_steamid64, p2_steamid64, recorder_steamid64
        FROM replay_metadata
        {where_clause} 
        ORDER BY upload_datetime_ DESC 
        LIMIT ? OFFSET ?
    """
    cursor.execute(query, query_params + [page_size, offset])

    
    columns = [col[0] for col in cursor.description]
    results = [dict(zip(columns, row)) for row in cursor.fetchall()]

    cursor.close()

    return jsonify({
        "page": page,
        "page_size": page_size,
        "results": results
    })




if __name__ == '__main__':
        #app.config['UPLOAD_FOLDER']= './replays'
        if not os.path.exists(app.config['UPLOAD_FOLDER']):
                os.makedirs(app.config['UPLOAD_FOLDER'])
        #app.config.from_object(Config)
#        engine = sqlalchemy.create_engine(app.config['SQLALCHEMY_DATABASE_URI'], echo= True)
#        inspector =         sqlalchemy.inspect(engine)
#        print(inspector.get_table_names())
#        print(engine.table_names())
#        db_insert()
        app.run(host = '0.0.0.0', port = 5000, debug=False) #5000


""" 
@app.route('/download/<path:filename>', methods=['GET'])
def download_replay(fname):
        print( 'fname: ')
        print(fname)
        return flask.send_from_directory(directory = app.config['UPLOAD_FOLDER'], filename = fname, download_name = fname) """
        



SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+$")

@app.route("/download/<filename>", methods = ['GET'])
def download_gzip(filename: str):
    ARCHIVE_DIR = Path(app.config['UPLOAD_FOLDER']).resolve()
    if not SAFE_NAME.match(filename):
        abort(400, "Invalid filename")

    if not filename.lower().endswith(".gz"):
        filename_on_disk = filename + ".gz"
        download_name = filename

    else:
        filename_on_disk = filename
        download_name = filename[:-3]
        

    path = (ARCHIVE_DIR / filename_on_disk).resolve()

    if ARCHIVE_DIR not in path.parents or not path.is_file():
        abort(404, f"File not found: {filename_on_disk}")

    # A client that takes gzip gets the stored file as it is: nothing to decompress here and
    # about 5 times fewer bytes to send. Older clients (no Accept-Encoding: gzip) get the
    # replay itself, as before.
    if "gzip" in request.headers.get("Accept-Encoding", "") and request.args.get("raw") != "1":
        response = send_file(path, mimetype="application/octet-stream", as_attachment=True, download_name=download_name)
        response.headers["Content-Encoding"] = "gzip"
        response.headers["Vary"] = "Accept-Encoding"
        return response


    try:
        with gzip.open(path, "rb") as f:
            data = f.read()
    except OSError:
        abort(400, f"Gzip error opening file: {filename_on_disk}")

    return send_file(
        io.BytesIO(data),
        as_attachment=True,
        download_name=download_name,
        mimetype="application/octet-stream",
    )