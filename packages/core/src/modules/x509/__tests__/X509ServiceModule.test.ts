import type { DependencyManager } from '../../../plugins'
import {
  X509Module,
  X509ModuleConfig,
  type X509ModuleConfigOptions,
  X509RevocationService,
  X509Service,
} from './../index'
import { X509CertificateCache } from '../X509CertificateCache'

const dependencyManager = {
  registerInstance: vi.fn(),
  registerSingleton: vi.fn(),
  registerContextScoped: vi.fn(),
  resolve: vi.fn().mockReturnValue({ logger: { warn: vi.fn() } }),
} as unknown as DependencyManager

describe('X509ServiceModule', () => {
  test('registers dependencies on the dependency manager', async () => {
    const options: X509ModuleConfigOptions = { parsedCertificateCacheLimit: 10 }
    const x509Module = new X509Module(options)

    x509Module.register(dependencyManager)

    expect(dependencyManager.registerInstance).toHaveBeenCalledTimes(1)
    expect(dependencyManager.registerInstance).toHaveBeenCalledWith(X509ModuleConfig, new X509ModuleConfig(options))

    expect(dependencyManager.registerSingleton).toHaveBeenCalledTimes(3)
    expect(dependencyManager.registerSingleton).toHaveBeenCalledWith(X509Service)
    expect(dependencyManager.registerSingleton).toHaveBeenCalledWith(X509CertificateCache)
    expect(dependencyManager.registerSingleton).toHaveBeenCalledWith(X509RevocationService)
  })
})
