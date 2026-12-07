import type { Memory } from "../entities/memory.entity"

export interface MemoryRepository {
  findById(id: string): Promise<Memory | null>
  /** Loads the memories that still exist; deleted ids are omitted. */
  findByIds(ids: string[]): Promise<Memory[]>
  findByConversationId(
    conversationId: string,
    limit?: number,
  ): Promise<Memory[]>
  create(memory: Memory): Promise<Memory>
  update(memory: Memory): Promise<Memory>
  deleteById(id: string): Promise<void>
}
