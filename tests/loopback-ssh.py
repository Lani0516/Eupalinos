"""Start an SSH fixture on a random IPv4 loopback port, entirely inside the QA profile."""
import getpass
import os
from pathlib import Path
import socket
import subprocess
import sys

directory = Path(sys.argv[1]).resolve()
user = getpass.getuser()
for name in ("host-key", "client-key"):
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(directory / name)], check=True)
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
server = directory / "sshd.conf"
server.write_text(f"""Port {port}
ListenAddress 127.0.0.1
HostKey "{directory}/host-key"
PidFile "{directory}/sshd.pid"
AuthorizedKeysFile "{directory}/client-key.pub"
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
DisableForwarding yes
AllowUsers {user}
SetEnv "HOME={directory}/picker-home"
""")
(directory / "known_hosts").write_text(f"[127.0.0.1]:{port} " + (directory / "host-key.pub").read_text())
includes = directory / "hosts.d"
includes.mkdir()
(directory / "ssh.conf").write_text(f'Include "{includes}/*.conf"\n')
(includes / "development.conf").write_text(f"""Host fixture build-mac
  HostName 127.0.0.1
  Port {port}
  User {user}
  IdentityFile "{directory}/client-key"
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile "{directory}/known_hosts"
  StrictHostKeyChecking yes
  BatchMode yes
Host confirm-host
  HostName 127.0.0.1
  Port {port}
  User {user}
  IdentityFile "{directory}/client-key"
  IdentitiesOnly yes
  UserKnownHostsFile "{directory}/picker-known-hosts"
  StrictHostKeyChecking ask
Host offline-fixture
  HostName 127.0.0.1
  ProxyCommand /usr/bin/false
Host *
  ConnectTimeout 3
""")
os.execv("/usr/sbin/sshd", ["/usr/sbin/sshd", "-D", "-e", "-f", str(server)])
