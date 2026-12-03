"""Deterministic metadata-only peers for the native desktop test build."""
import json
from pathlib import Path
import sys

version = Path(__file__).with_name("expanded-model-catalog")
expanded = version.exists() and version.read_text() == "expanded"


def emit(value):
    print(json.dumps(value), flush=True)


def codex(model, label, efforts, default, tiers, recommended=False):
    return dict(id=model, model=model, displayName=label, isDefault=recommended,
                supportedReasoningEfforts=[{"reasoningEffort": e} for e in efforts],
                defaultReasoningEffort=default, serviceTiers=[{"id": t} for t in tiers])


if sys.argv[1] == "claude":
    rows = [
        dict(value="default", resolvedModel="claude-opus-5-5", displayName="Default"),
        dict(value="opus", resolvedModel="claude-opus-5-5", displayName="Opus 5.5", supportedEffortLevels=["low","medium","high","xhigh","max"], supportsFastMode=True),
        dict(value="sonnet", resolvedModel="claude-sonnet-5-5", displayName="Sonnet 5.5", supportedEffortLevels=["low","high"]),
    ]
    if expanded:
        rows.append(dict(value="test-next", resolvedModel="claude-fixture-next", displayName="New Claude fixture", supportedEffortLevels=["low","adaptive-test"]))
    for line in sys.stdin:
        packet = json.loads(line)
        request = packet["request"]
        if request["subtype"] == "initialize":
            result = {"models": rows, "account": {"apiProvider": "firstParty", "subscriptionType": "max"}}
        elif request == {"subtype": "get_usage", "skip_behaviors": True}:
            result = {"subscription_type": "max", "rate_limits_available": True,
                      "rate_limits": {"five_hour": {"utilization": 0}, "seven_day": {"utilization": 46}}}
        else:
            raise ValueError(request)
        emit({"type":"control_response","response":{"request_id":packet["request_id"],"subtype":"success","response":result}})
else:
    for line in sys.stdin:
        req = json.loads(line)
        method = req["method"]
        if method == "initialized":
            continue
        if method == "initialize":
            result = {"userAgent": "Fixture"}
        elif method == "account/read":
            result = {"account": {"type": "chatgpt", "planType": "pro"}}
        elif method == "account/rateLimits/read":
            result = {"rateLimits": {"limitId": "codex", "primary": {"windowDurationMins": 10080, "usedPercent": 60}, "secondary": None}}
        elif method == "model/list" and req["params"].get("cursor") is None:
            result = {"data": [codex("gpt-6.2-sol","GPT-6.2 Sol",["low","medium","high","xhigh","max","ultra"],"medium",["priority","ultrafast"],True), {"id":"hidden-model","hidden":True}], "nextCursor":"fixture-page-two"}
        elif method == "model/list" and req["params"]["cursor"] == "fixture-page-two":
            rows = [codex("gpt-6.2-astra","GPT-6.2 Astra",["high","max"],"high",["priority"])]
            rows.extend([
                codex("gpt-6-luna", "GPT-6-Luna", ["low", "medium"], "medium", ["priority"]),
                codex("fixture-standard", "Fixture Standard", ["medium", "max", "ultra"], "medium", ["priority"]),
                codex("fixture-compact", "Fixture Compact", ["low"], "low", []),
            ])
            if expanded:
                rows.append(codex("gpt-fixture-next","New Codex fixture",["low","novel-test"],"novel-test",["burst-test"]))
            result = {"data":rows, "nextCursor":None}
        else:
            raise ValueError(method)
        emit({"id":req["id"],"result":result})
