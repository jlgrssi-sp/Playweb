import hmac
import re
import threading
import time

REMOTE_ROOM_TTL = 12 * 3600


class RemoteRoomRegistry:
    """Gestiona salas en memoria para el mando a distancia móvil -> TV/PC."""

    def __init__(self, ttl_seconds=REMOTE_ROOM_TTL, on_room_removed=None):
        self.lock = threading.Lock()
        self.rooms = {}
        self.ttl_seconds = ttl_seconds
        self.on_room_removed = on_room_removed

    @staticmethod
    def sanitize_id(val, min_len=6, max_len=48):
        clean = re.sub(r"[^a-zA-Z0-9_-]", "", str(val or "").strip())
        if len(clean) < min_len:
            raise ValueError("Identificador de sala remota inválido.")
        return clean[:max_len]

    def cleanup_stale(self, now):
        stale = [rid for rid, r in self.rooms.items() if now - r.get("updatedAt", 0) > self.ttl_seconds]
        for rid in stale:
            self.rooms.pop(rid, None)
            if self.on_room_removed:
                try:
                    self.on_room_removed(rid)
                except Exception:
                    pass
        if len(self.rooms) > 500:
            oldest = sorted(self.rooms.items(), key=lambda kv: kv[1].get("updatedAt", 0))[:100]
            for rid, _ in oldest:
                self.rooms.pop(rid, None)
                if self.on_room_removed:
                    try:
                        self.on_room_removed(rid)
                    except Exception:
                        pass

    def ensure_room(self, room_id_raw, secret_raw, create=False):
        room_id = self.sanitize_id(room_id_raw, 4, 32)
        secret = self.sanitize_id(secret_raw, 8, 64)
        now = time.time()
        with self.lock:
            self.cleanup_stale(now)
            room = self.rooms.get(room_id)
            if not room:
                if not create:
                    return None
                room = {
                    "secret": secret,
                    "cond": threading.Condition(),
                    "seq": 0,
                    "commands": [],
                    "state": {},
                    "media": [],
                    "updatedAt": now,
                }
                self.rooms[room_id] = room
                return room
            if not hmac.compare_digest(room["secret"], secret):
                raise PermissionError("Código secreto de sala remota incorrecto.")
            room["updatedAt"] = now
            return room
