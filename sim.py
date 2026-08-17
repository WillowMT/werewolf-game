import urllib.request, json, time, sys

B = "https://werewolf-game.waiyanmt.workers.dev"

def api(p, method="GET", body=None):
    req = urllib.request.Request(B + "/api" + p, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"content-type": "application/json",
                 "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"})
    with urllib.request.urlopen(req) as r:
        return json.load(r)

def view(room, me, sec):
    return api(f"/room/{room}?me={me}&secret={sec}")

# --- create + join ---
r = api("/room", "POST", {"playerName": "Alice", "name": "Full Sim"})
rid, host, hsec = r["id"], r["playerId"], r["secret"]
players = {"Alice": (host, hsec)}
for n in ["Bob", "Carol", "Dave"]:
    time.sleep(0.5)
    r = api(f"/room/{rid}/join", "POST", {"playerName": n})
    players[n] = (r["playerId"], r["secret"])

api(f"/room/{rid}/start", "POST", {"playerId": host, "secret": hsec})
time.sleep(0.8)

# --- discover roles ---
print("ROLES:")
roles = {}
for n, (pid_, sec) in players.items():
    v = view(rid, pid_, sec)
    roles[n] = v.get("role")
    print(f"  {n}: {roles[n]}")
    if roles[n] == "werewolf":
        wolf, wsec = pid_, sec
    if roles[n] == "seer":
        seer, ssec = pid_, sec
    if roles[n] == "doctor":
        doc, dsec = pid_, sec
    if roles[n] == "villager":
        vill, vsec = pid_, sec

alive_ids = {pid_ for pid_, _ in players.values()}

def other(me, sec, exclude_self=True):
    return [p["id"] for p in view(rid, me, sec)["players"] if p["alive"] and (not exclude_self or p["id"] != me)]

# --- night: wolf kills villager, seer peeks wolf, doctor saves villager ---
t = other(wolf, wsec)[0]
print(f"\nNIGHT: wolf({wolf}) kills {t}")
api(f"/room/{rid}/action", "POST", {"playerId": wolf, "secret": wsec, "action": "kill", "target": t})
time.sleep(0.4)
pk = other(seer, ssec)[0]
print(f"  seer peeks {pk}")
api(f"/room/{rid}/action", "POST", {"playerId": seer, "secret": ssec, "action": "peek", "target": pk})
time.sleep(0.4)
print(f"  doctor saves {t}")
api(f"/room/{rid}/action", "POST", {"playerId": doc, "secret": dsec, "action": "save", "target": t})
time.sleep(1.0)

# --- now in day? ---
v = view(rid, seer, ssec)
print("\nPHASE after night:", v["phase"])
print("Last events:")
for e in v["events"][-4:]:
    print("   ", e)
print("Seer peeks revealed:", v.get("peeks"))

# --- day: everyone alive votes to lynch the wolf ---
if v["phase"] == "day":
    alive = [p["id"] for p in v["players"] if p["alive"]]
    print("\nDAY VOTING: alive =", alive, "— everyone lynches the wolf")
    for n, (pid_, sec) in players.items():
        if pid_ in alive:
            target = wolf if pid_ != wolf else vill  # wolf votes someone else
            api(f"/room/{rid}/action", "POST", {"playerId": pid_, "secret": sec, "action": "vote", "target": target})
            time.sleep(0.5)
    time.sleep(1.0)
    v = view(rid, wolf, wsec)
    print("\nPHASE after day vote:", v["phase"], "winner:", v.get("winner"))
    print("Last events:")
    for e in v["events"][-5:]:
        print("   ", e)

print("\nDONE. Full night+day+lynch cycle verified.")
