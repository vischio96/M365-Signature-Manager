#Requires -Version 7.0
<#
    Worker PowerShell di Email Signature Manager (tenant Microsoft 365).
    Riceve comandi JSON (uno per riga) su stdin e risponde su stdout con righe che iniziano con "@@".
    Un processo per tenant, autenticazione app-only con certificato (Connect-ExchangeOnline -Certificate).
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)

Import-Module ExchangeOnlineManagement -ErrorAction Stop

function Send-Response([hashtable]$Obj) {
    $json = ConvertTo-Json -InputObject $Obj -Depth 12 -Compress
    [Console]::Out.WriteLine('@@' + $json)
    [Console]::Out.Flush()
}

# Proprietà tecniche/interne da non mostrare come attributi utente
$SkipProps = @(
    'RunspaceId', 'PSComputerName', 'PSShowComputerName', 'PSSourceJobInstanceId', 'ObjectState', 'IsValid',
    'ExchangeVersion', 'OriginatingServer', 'ObjectClass', 'OrganizationId', 'Id', 'Identity', 'DistinguishedName',
    'WhenChangedUTC', 'WhenCreatedUTC', 'OrganizationalUnit', 'ExchangeObjectId', 'Guid', 'ObjectCategory',
    'ExchangeGuid', 'MailboxLocations', 'SID', 'SidHistory', 'Sid'
)

function ConvertTo-AttrValue($Value) {
    if ($null -eq $Value) { return $null }
    if ($Value -is [string]) { return $Value }
    if ($Value -is [bool]) { if ($Value) { return 'True' } else { return $null } }
    if ($Value -is [guid]) { if ($Value -eq [guid]::Empty) { return $null } else { return "$Value" } }
    if ($Value -is [System.Collections.IEnumerable]) {
        $items = @($Value | ForEach-Object { if ($null -ne $_) { "$_" } } | Where-Object { $_ -ne '' })
        if ($items.Count -eq 0) { return $null }
        return ($items -join '; ')
    }
    return "$Value"
}

function Add-Attributes([System.Collections.Specialized.OrderedDictionary]$Target, $Source) {
    if ($null -eq $Source) { return }
    foreach ($p in $Source.PSObject.Properties) {
        if ($SkipProps -contains $p.Name) { continue }
        if ($Target.Contains($p.Name)) { continue }
        $val = $null
        try { $val = ConvertTo-AttrValue $p.Value } catch { continue }
        if ([string]::IsNullOrWhiteSpace($val)) { continue }
        $Target[$p.Name] = $val
    }
}

function Get-TenantUsers {
    $types = @('UserMailbox', 'SharedMailbox')
    $users = @(Get-User -RecipientTypeDetails $types -ResultSize Unlimited)
    $mailboxes = @(Get-EXOMailbox -RecipientTypeDetails $types -ResultSize Unlimited -PropertySets Minimum, Custom)
    $byUpn = @{}
    foreach ($m in $mailboxes) { if ($m.UserPrincipalName) { $byUpn[$m.UserPrincipalName.ToLower()] = $m } }
    $list = [System.Collections.Generic.List[object]]::new()
    foreach ($u in $users) {
        if (-not $u.UserPrincipalName) { continue }
        $m = $byUpn[$u.UserPrincipalName.ToLower()]
        if ($null -eq $m) { continue }
        $attrs = [ordered]@{}
        Add-Attributes -Target $attrs -Source $u
        Add-Attributes -Target $attrs -Source $m
        $list.Add([ordered]@{
            id          = "$($m.PrimarySmtpAddress)"
            displayName = "$($u.DisplayName)"
            upn         = "$($u.UserPrincipalName)"
            type        = "$($m.RecipientTypeDetails)"
            attributes  = $attrs
        })
    }
    return , $list.ToArray()
}

function Get-SignatureInfo([string]$Id) {
    $c = Get-MailboxMessageConfiguration -Identity $Id
    return @{
        id                      = $Id
        html                    = "$($c.SignatureHtml)"
        text                    = "$($c.SignatureText)"
        autoAddSignature        = [bool]$c.AutoAddSignature
        autoAddSignatureOnReply = [bool]$c.AutoAddSignatureOnReply
    }
}

function Invoke-WorkerCommand($Req) {
    $a = $Req.args
    switch ([string]$Req.cmd) {
        'ping' {
            return @{ pong = $true; ps = $PSVersionTable.PSVersion.ToString(); exo = (Get-Module ExchangeOnlineManagement).Version.ToString() }
        }
        'connect' {
            try { Disconnect-ExchangeOnline -Confirm:$false -ErrorAction SilentlyContinue | Out-Null } catch { }
            $bytes = [Convert]::FromBase64String([string]$a.pfx)
            $X509 = [System.Security.Cryptography.X509Certificates.X509Certificate2]
            $Flags = [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]
            try { $cert = $X509::new($bytes, [string]$a.password, $Flags::EphemeralKeySet) }
            catch { $cert = $X509::new($bytes, [string]$a.password, $Flags::Exportable) }
            Connect-ExchangeOnline -AppId ([string]$a.appId) -Organization ([string]$a.organization) -Certificate $cert -ShowBanner:$false | Out-Null
            return @{ connected = $true }
        }
        'disconnect' {
            try { Disconnect-ExchangeOnline -Confirm:$false | Out-Null } catch { }
            return @{ connected = $false }
        }
        'getUsers' { return , (Get-TenantUsers) }
        'getSignature' { return (Get-SignatureInfo ([string]$a.id)) }
        'setSignature' {
            $id = [string]$a.id
            $prev = Get-MailboxMessageConfiguration -Identity $id
            $p = @{ Identity = $id; SignatureHtml = [string]$a.html; Confirm = $false }
            if ($null -ne $a.text) { $p.SignatureText = [string]$a.text }
            if ($null -ne $a.autoNew) { $p.AutoAddSignature = [bool]$a.autoNew }
            if ($null -ne $a.autoReply) { $p.AutoAddSignatureOnReply = [bool]$a.autoReply }
            Set-MailboxMessageConfiguration @p
            return @{
                previousHtml      = "$($prev.SignatureHtml)"
                previousAutoNew   = [bool]$prev.AutoAddSignature
                previousAutoReply = [bool]$prev.AutoAddSignatureOnReply
            }
        }
        'getOrgConfig' {
            $o = Get-OrganizationConfig
            return @{ name = "$($o.DisplayName)"; identity = "$($o.Identity)"; postponeRoaming = [bool]$o.PostponeRoamingSignaturesUntilLater }
        }
        'setOrgConfig' {
            Set-OrganizationConfig -PostponeRoamingSignaturesUntilLater ([bool]$a.postponeRoaming)
            return @{ postponeRoaming = [bool]$a.postponeRoaming }
        }
        default { throw "Comando sconosciuto: $($Req.cmd)" }
    }
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $req = $null
    try { $req = ConvertFrom-Json -InputObject $line } catch { continue }
    try {
        $result = Invoke-WorkerCommand $req
        Send-Response @{ id = $req.id; ok = $true; result = $result }
    } catch {
        Send-Response @{ id = $req.id; ok = $false; error = $_.Exception.Message }
    }
}
