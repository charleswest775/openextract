"""Makes the development engine slow at saving photos, for scripts/e2e/suites/during-save.mjs: a made-up phone's are
saved before anyone could click anything. Python runs this by itself when its folder is on PYTHONPATH."""
import sys
import threading
import time


def _slow_down():
    while True:
        photos = sys.modules.get("photos")
        if hasattr(photos, "PhotoExtractor"):
            break
        time.sleep(0.01)
    put = photos.PhotoExtractor._put

    def slow_put(*args):
        time.sleep(4)  # the made-up phone has four photos
        return put(*args)

    photos.PhotoExtractor._put = staticmethod(slow_put)


threading.Thread(target=_slow_down, daemon=True).start()
