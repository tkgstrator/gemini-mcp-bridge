"""Install the dedicated browser worker for the current macOS GUI user."""
from pathlib import Path
import os, plistlib, subprocess, shutil
os.umask(0o077)
home=Path.home()
label="jp.qleap.twinport-bun"
target=home/"Library/LaunchAgents"/(label+".plist")
repo=Path(__file__).resolve().parents[1]
bun=shutil.which("bun")
assert bun and (home/".config/twinport-bun/worker").is_file()
spec=dict(Label=label,ProgramArguments=[bun,str(repo/"deploy/worker.mjs")],
          WorkingDirectory=str(repo),RunAtLoad=True,KeepAlive=True,ThrottleInterval=20,
          EnvironmentVariables={"HOME":str(home),"PATH":"/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin"},
          StandardErrorPath="/dev/null",StandardOutPath="/dev/null")
with target.open("xb") as f: plistlib.dump(spec,f)
subprocess.run(["plutil","-lint",str(target)],check=True)
subprocess.run(["launchctl","bootstrap","gui/"+str(os.getuid()),str(target)],check=True)
