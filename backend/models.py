from flask_sqlalchemy import SQLAlchemy
from sqlalchemy import DateTime
from sqlalchemy.dialects.mysql import TINYINT, SMALLINT, MEDIUMINT, VARBINARY
db = SQLAlchemy()

class ReplayOrm(db.Model):
        __tablename__ = "replay_metadata"

        p1 = db.Column(db.String(255))
        p1_toon = db.Column(db.Integer)
        p2 = db.Column(db.String(255))
        p2_toon = db.Column(db.Integer)
        recorder = db.Column(db.String(255))
        winner = db.Column(db.Integer)
        filename = db.Column(db.String(255), primary_key=True)
        datetime_ = db.Column(DateTime)
        upload_datetime_ = db.Column(DateTime)
        datetime_recorder = db.Column(DateTime)       # the recorder's clock (migrations/006)
        recorder_tz = db.Column(db.SmallInteger)      # its UTC offset in minutes, NULL = unknown
        p1_steamid64 = db.Column(db.Integer)
        p2_steamid64 = db.Column(db.Integer)
        recorder_steamid64 = db.Column(db.Integer)
        p1_level = db.Column(db.SmallInteger)
        p2_level = db.Column(db.SmallInteger)
        
        # from the replay header (migrations/009, backend/replay_header.py); NULL = not known
        stage = db.Column(TINYINT(unsigned=True))
        bgm = db.Column(TINYINT(unsigned=True))
        rounds_to_win = db.Column(TINYINT(unsigned=True))
        round_time = db.Column(TINYINT(unsigned=True))
        netplay = db.Column(TINYINT(unsigned=True))
        p1_color = db.Column(TINYINT(unsigned=True))
        p2_color = db.Column(TINYINT(unsigned=True))
        p1_flags = db.Column(TINYINT(unsigned=True))
        p2_flags = db.Column(TINYINT(unsigned=True))
        rounds_played = db.Column(TINYINT(unsigned=True))
        round_winners = db.Column(SMALLINT(unsigned=True))
        round_frames = db.Column(VARBINARY(12))
        match_frames = db.Column(MEDIUMINT(unsigned=True))
        # the mod version that recorded it (migrations/013, backend/im_version.py); NULL = not sent
        im_version = db.Column(SMALLINT(unsigned=True))


HEADER_COLUMNS = ("stage", "bgm", "rounds_to_win", "round_time", "netplay", "p1_color", "p2_color",
                  "p1_flags", "p2_flags", "rounds_played", "round_winners", "round_frames", "match_frames")
