"""Generate table for reviewed Docker bridges only. Print to stdout, never apply."""
import argparse
import ipaddress
from pathlib import Path
import re
p=argparse.ArgumentParser()
p.add_argument("--bridge",action="append",required=True)
p.add_argument("--allow",action="append",default=[])
p.add_argument("--enforce-reviewed",action="store_true")
a=p.parse_args()
if not all(re.fullmatch(r"br-[a-f0-9]{12}",s) for s in a.bridge):
    p.error("Expected dedicated Docker bridges")
conf=Path(__file__).with_name("forward.nft").read_text()
if a.enforce_reviewed:
    conf=conf.replace('counter comment','counter drop comment')
print(conf)
print("add element inet sg_forward bridges { "+", ".join('"'+s+'"' for s in a.bridge)+" }")
for entry in sorted(set(a.allow)):
    addr,port=entry.rsplit(",",1)
    addr=ipaddress.ip_address(addr)
    if not addr.is_global or addr.is_multicast or not port.isdecimal() or not 1<=int(port)<=65535:
        p.error("Only reviewed public addresses and ports")
    print(f"add element inet sg_forward targets{addr.version} {{ {addr} . {int(port)} }}")
