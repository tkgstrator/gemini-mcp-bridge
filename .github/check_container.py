"""Build the image and run its real entrypoint without network access."""
import secrets
import subprocess
import tempfile
from pathlib import Path


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def main():
    label = "gemini-bridge-ci"
    name = f"{label}-{secrets.token_hex(8)}"
    image = f"{name}:test"
    with tempfile.TemporaryDirectory(prefix=label) as tmp:
        directory = Path(tmp)
        # Disposable keys for the unprivileged image user. No production mounts.
        for key in ("api", "worker", "mcp"):
            path = directory / key
            path.write_text(secrets.token_hex(32))
            path.chmod(0o444)
        directory.chmod(0o755)
        container = None
        try:
            subprocess.run(["docker", "build", "-f", "deploy/Dockerfile", "-t", image, "."], check=True)
            container = docker(
                "create", "--name", name, "--label", label, "--network", "none",
                "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                "--mount", f"type=bind,src={directory.resolve()},dst=/run/secrets,readonly", image,
            )
            docker("start", container)
            print(docker("exec", container, "bun", "-e", SMOKE))
        finally:
            if container:
                docker("rm", "-f", container)
            if docker("image", "ls", "-q", image):
                docker("image", "rm", image)
        assert not docker("ps", "-aq", "--filter", f"name=^/{name}$")


SMOKE = """
const url = 'http://127.0.0.1:14328'
const check = (ok, step) => { if (!ok) throw Error(step) }
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(url + '/health')).ok) break } catch {}
  await Bun.sleep(100)
}
check((await (await fetch(url + '/health')).json()).ok, 'health')
const headers = async name => ({
  authorization: 'Bearer ' + (await Bun.file('/run/secrets/' + name).text()).trim()
})
const models = url + '/v1/models'
check((await fetch(models)).status === 401, 'unauthenticated request')
check((await fetch(models, {headers: await headers('worker')})).status === 401, 'key isolation')
const catalog = await fetch(models, {headers: await headers('api')})
check(catalog.ok && (await catalog.json()).data.some(m=>m.id==='gemini-web-auto'), 'model list')
const rpc = await fetch(url + '/mcp', {
  method: 'POST', headers: await headers('mcp'),
  body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'gemini_web_status'}})
})
check((await rpc.json()).result.structuredContent.connected === false, 'offline worker')
console.log('PASS container health, auth, model list and MCP status')
"""

if __name__ == "__main__":
    main()
