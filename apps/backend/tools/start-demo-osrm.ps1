$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$dataDir = Join-Path $repoRoot '.local-demo-routing'
$osmFile = Join-Path $dataDir 'riyadh-demo.osm'
$containerName = 'rebuild-demo-osrm-riyadh'
$image = 'ghcr.io/project-osrm/osrm-backend:v5.27.1'

New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
Set-Content -LiteralPath (Join-Path $dataDir '.gitignore') -Value "*`n!.gitignore"
if (-not (Test-Path -LiteralPath $osmFile)) {
  $url = 'https://api.openstreetmap.org/api/0.6/map?bbox=46.67,24.71,46.695,24.73'
  curl.exe --fail --silent --show-error --max-time 90 --user-agent 'ReBuild graduation demo local routing/1.0' --output $osmFile $url
  if ($LASTEXITCODE -ne 0) { throw "OpenStreetMap extract download failed (curl $LASTEXITCODE)." }
}
if ((Get-Item -LiteralPath $osmFile).Length -lt 100000 -or (Get-Content -LiteralPath $osmFile -TotalCount 1) -notmatch '<\?xml') {
  throw 'The local OSM extract is missing or invalid.'
}

$inspect = docker inspect $containerName 2>$null
if ($LASTEXITCODE -eq 0) {
  $container = $inspect | ConvertFrom-Json | Select-Object -First 1
  $published = $container.NetworkSettings.Ports.'5000/tcp'
  $mount = $container.Mounts | Where-Object Destination -eq '/data'
  $expectedSource = (Resolve-Path $dataDir).Path
  if ($container.Config.Image -ne $image -or $published.HostIp -ne '127.0.0.1' -or $published.HostPort -ne '15006' -or -not $mount -or $mount.Source -ne $expectedSource -or (($container.Config.Cmd -join ' ') -notmatch '/data/riyadh-demo\.osrm')) {
    throw "Container $containerName exists with unexpected identity; refusing to alter it."
  }
  if ($container.State.Running) { Write-Output "$containerName already running at 127.0.0.1:15006"; exit 0 }
  docker start $containerName | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the verified Riyadh OSRM container.' }
  Write-Output "$containerName started at 127.0.0.1:15006"
  exit 0
}

docker run --rm --volume "${dataDir}:/data" $image osrm-extract -p /opt/car.lua /data/riyadh-demo.osm
if ($LASTEXITCODE -ne 0) { throw 'OSRM extraction failed.' }
docker run --rm --volume "${dataDir}:/data" $image osrm-partition /data/riyadh-demo.osrm
if ($LASTEXITCODE -ne 0) { throw 'OSRM partition failed.' }
docker run --rm --volume "${dataDir}:/data" $image osrm-customize /data/riyadh-demo.osrm
if ($LASTEXITCODE -ne 0) { throw 'OSRM customization failed.' }
docker run --detach --name $containerName --restart unless-stopped --publish '127.0.0.1:15006:5000' --volume "${dataDir}:/data:ro" $image osrm-routed --algorithm mld /data/riyadh-demo.osrm
if ($LASTEXITCODE -ne 0) { throw 'Could not start the Riyadh OSRM container.' }
Write-Output "$containerName started at 127.0.0.1:15006"
