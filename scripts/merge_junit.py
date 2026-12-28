#!/usr/bin/env python3
"""Merge per-suite JUnit XML files (sbt writes one per test class) into one report.

Specify reads one file per entry in formal/specify.json testReports, so the backend's
target/test-reports/TEST-*.xml files are combined into reports/backend.xml.

Usage: scripts/merge_junit.py <input-dir> <output-file>
"""
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def main(src: str, out: str) -> int:
    files = sorted(Path(src).glob("TEST-*.xml"))
    if not files:
        print(f"no TEST-*.xml under {src}", file=sys.stderr)
        return 1
    root = ET.Element("testsuites")
    for f in files:
        suite = ET.parse(f).getroot()
        suites = [suite] if suite.tag == "testsuite" else list(suite.iter("testsuite"))
        for s in suites:
            for prop in s.findall("properties"):
                s.remove(prop)  # sbt copies every JVM system property into each suite
            root.append(s)
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    ET.ElementTree(root).write(out, encoding="utf-8", xml_declaration=True)
    print(f"merged {len(files)} suites into {out}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2]))
