import { createFileRoute, redirect } from '@tanstack/react-router'
import { blobUrlManager } from '@/infrastructure/browser/blob-url-manager'
import { clearPendingMediaRequests } from '@/features/media-library/utils/media-resolver-requests'

export const Route = createFileRoute('/projects/')({
  beforeLoad: async () => {
    // Clean up any media blob URLs when returning from the editor
    blobUrlManager.releaseAll()
    clearPendingMediaRequests()
    throw redirect({ to: '/' })
  },
})
