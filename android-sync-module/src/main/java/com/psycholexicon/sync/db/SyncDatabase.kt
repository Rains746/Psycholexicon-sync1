package com.psycholexicon.sync.db

import androidx.room.*

@Entity(tableName = "synced_resources")
data class SyncedResourceEntity(
    @PrimaryKey val resourceKey: String,
    val resourceType: String,
    val resourceVersion: Int,
    val sha256: String,
    val payloadJson: String,
    val updatedAt: Long
)

@Entity(tableName = "sync_state")
data class SyncStateEntity(
    @PrimaryKey val id: Int = 1,
    val activeVersion: String?,
    val activeChecksum: String?,
    val lastEtag: String?,
    val lastSyncedAt: Long,
    val lastStatus: String,
    val lastError: String?
)

@Entity(tableName = "sync_logs")
data class SyncLogEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val fromVersion: String?,
    val toVersion: String?,
    val syncMode: String,
    val status: String,
    val bytesDownloaded: Long,
    val errorMessage: String?,
    val timestamp: Long
)

@Dao
interface SyncDao {
    @Query("SELECT * FROM sync_state WHERE id = 1")
    suspend fun getState(): SyncStateEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun saveState(state: SyncStateEntity)

    @Query("SELECT * FROM synced_resources WHERE resourceKey = :key")
    suspend fun getResource(key: String): SyncedResourceEntity?

    @Query("SELECT * FROM synced_resources WHERE resourceType = :type")
    suspend fun getResourcesByType(type: String): List<SyncedResourceEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertResources(resources: List<SyncedResourceEntity>)

    @Query("DELETE FROM synced_resources WHERE resourceKey IN (:keys)")
    suspend fun deleteByKeys(keys: List<String>)

    @Insert
    suspend fun insertLog(log: SyncLogEntity)

    @Transaction
    suspend fun applyAtomicUpdate(
        upserts: List<SyncedResourceEntity>,
        deletedKeys: List<String>,
        newState: SyncStateEntity
    ) {
        if (deletedKeys.isNotEmpty()) deleteByKeys(deletedKeys)
        if (upserts.isNotEmpty()) upsertResources(upserts)
        saveState(newState)
    }
}

@Database(
    entities = [SyncedResourceEntity::class, SyncStateEntity::class, SyncLogEntity::class],
    version = 1,
    exportSchema = false
)
abstract class SyncDatabase : RoomDatabase() {
    abstract fun syncDao(): SyncDao
}
