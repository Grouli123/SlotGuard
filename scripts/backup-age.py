"""Check an operator-maintained marker, touched only after backup verification."""
import sys, time, os
try:
    age = time.time() - os.stat(sys.argv[1]).st_mtime
    if not 0 <= age <= 26*3600:
        sys.exit("Backup verification expired or clock skew")
except (IndexError, OSError):
    sys.exit("No backup verification marker")
print("Verified backup age (hours):",round(age/3600,1))
