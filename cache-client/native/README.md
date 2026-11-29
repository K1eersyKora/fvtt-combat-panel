# Build Windows x64 releases

Use PowerShell, Windows x64 Node.js 24, .NET Framework 4.8 and the Microsoft.Web.WebView2 NuGet SDK. Install the app's pinned `ws` dependency from the source directory with `npm --prefix app install`.

```powershell
.\native\build.ps1 -OutDir .\dist\native -WebView2SdkPath 'D:\sdk\Microsoft.Web.WebView2'
.\tools\Build-Windows-Releases.ps1 -OutputDir .\dist -WorkDir .\dist\build -NodePath (Get-Command node.exe).Source -WebView2SdkPath 'D:\sdk\Microsoft.Web.WebView2'
```

`-WebView2BinaryDir` accepts an existing folder with the net462 Core/WinForms DLLs and the x64 loader. `-CompilerPath` overrides the Windows .NET Framework compiler. The packager takes an optional `-WsPath` to a locally supplied copy of the pinned dependency. Each ZIP contains a `SHA256SUMS.json` covering its payload. Third-party license notices are in `../licenses`.

The Windows E2E runner lives at `../test/test-e2e-zero-traffic.mjs`. Run `node .\test\test-e2e-zero-traffic.mjs --report .\dist\cache-client-verify-report.json` to exercise the source checkout or pass the extracted portable roots with `--clientRoot` and `--syncRoot`. Add `--native` for the packaged launcher smoke test.
